import { normalizePlate } from '@cmms/domain';
import { AppError } from './platform';
import { need, systemUser, type Ctx } from './context';
import { notify } from './common';
import { recordReading } from './vehicles';
import type { TelematicsImport, Vehicle } from './schema';

/**
 * Kilometraje GPS desde el reporte diario de Ituran «Administración de vehículos» (Vehicles_Management.xls).
 * En Google: la API de Gmail (solo lectura) busca el correo y Drive convierte el .xls a hoja para leerlo.
 */
export interface IturanRow { plate: string; odometer: number; group: string | null }
export interface MailReport { messageId: string; receivedAt: Date; filename: string; grid(): unknown[][] }
/** Busca en el correo los reportes recibidos desde `since` (implementación de Google en gas-platform.ts). */
export type ReportFinder = (since: Date) => MailReport[];

/** Remitente del reporte diario de Ituran (se puede cambiar en Configuración). */
export const ITURAN_SENDER = 'reporter@worldfleet.com';

export const ITURAN = { start: '08:15', deadline: '12:00' } as const;

const norm = (v: unknown) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

/** Ubica las columnas por nombre («Placas», y «Actual» bajo «Kilometraje») para tolerar columnas nuevas o reordenadas. */
export function parseIturanGrid(grid: unknown[][]): { account: string | null; rows: IturanRow[] } {
  const hdr = grid.findIndex((r) => r.some((c) => /^placas?$/.test(norm(c))));
  if (hdr < 0) throw new AppError('ITURAN_REPORT_INVALID', 'No se encontró la columna «Placas»: el formato del reporte de Ituran cambió', 422);
  const head = grid[hdr]!;
  const above = grid[hdr - 1] ?? [];
  const plateCol = head.findIndex((c) => /^placas?$/.test(norm(c)));
  let kmCol = head.findIndex((c, i) => norm(c) === 'actual' && [i, i - 1].some((j) => norm(above[j]).startsWith('kilometraje')));
  if (kmCol < 0) kmCol = head.findIndex((c) => /^kilometraje( actual)?$|^odometro$/.test(norm(c)));
  if (kmCol < 0) throw new AppError('ITURAN_REPORT_INVALID', 'No se encontró la columna de kilometraje «Actual»: el formato del reporte de Ituran cambió', 422);
  const groupCol = head.findIndex((c) => norm(c) === 'grupo');
  const account = grid.slice(0, hdr).flat().map((c) => String(c ?? '').trim()).filter((c) => c && !/administraci/i.test(c))[0] ?? null;
  const rows: IturanRow[] = [];
  for (let i = hdr + 1; i < grid.length; i++) {
    const r = grid[i]!;
    const plate = normalizePlate(String(r[plateCol] ?? ''));
    const raw = r[kmCol];
    const km = typeof raw === 'number' ? raw : Number(String(raw ?? '').replace(/\./g, '').replace(',', '.'));
    if (!plate || !Number.isFinite(km) || km <= 0) continue;
    rows.push({ plate, odometer: Math.round(km), group: groupCol >= 0 ? String(r[groupCol] ?? '').trim() || null : null });
  }
  if (!rows.length) throw new AppError('ITURAN_REPORT_INVALID', 'El reporte no trae vehículos con kilometraje', 422);
  return { account, rows };
}

/** Registra el kilometraje de cada vehículo con las reglas de lectura de siempre y recalcula el preventivo. */
export function importIturanGrid(ctx: Ctx, grid: unknown[][], meta: { source: 'ituran_email' | 'ituran_upload'; receivedAt: Date; filename: string | null; messageId: string | null }) {
  if (meta.messageId && ctx.db.all<TelematicsImport>('telematics_imports').some((x) => x.messageId === meta.messageId)) return { duplicate: true };
  let report;
  try {
    report = parseIturanGrid(grid);
  } catch (e) {
    const message = e instanceof AppError ? e.message : 'No fue posible leer el reporte';
    ctx.db.insert<TelematicsImport>('telematics_imports', { id: ctx.p.uuid(), source: meta.source, messageId: meta.messageId, receivedAt: meta.receivedAt.toISOString(), filename: meta.filename, status: 'failed', summary: { error: message } });
    notify(ctx, { kind: 'telematics_failed', permission: 'vehicle.change_status', title: 'No se pudo leer el reporte de Ituran', body: `${message}. Archivo: ${meta.filename ?? '—'}. El kilometraje de hoy no se actualizó.`, link: '#/ituran' });
    throw e;
  }
  const sys = { ...ctx, user: systemUser() };
  const fleet = new Map(ctx.db.all<Vehicle>('vehicles').map((v) => [normalizePlate(v.plate), v]));
  const s = { account: report.account, vehicles: report.rows.length, updated: [] as { plate: string; from: number | null; to: number }[], unchanged: [] as string[], flagged: [] as { plate: string; km: number; reason: string }[], rejected: [] as { plate: string; km: number; current: number | null; reason: string }[], unknownPlates: [] as { plate: string; km: number; group: string | null }[], retired: [] as string[], pmGenerated: [] as string[] };
  for (const row of report.rows) {
    const v = fleet.get(row.plate);
    if (!v) { s.unknownPlates.push({ plate: row.plate, km: row.odometer, group: row.group }); continue; }
    if (v.status === 'retired') { s.retired.push(v.plate); continue; }
    if (v.currentOdometer === row.odometer) { s.unchanged.push(v.plate); continue; }
    try {
      const r = recordReading(sys, v.id, { value: row.odometer, readAt: meta.receivedAt.toISOString(), source: 'gps' });
      if (r.status === 'flagged') s.flagged.push({ plate: v.plate, km: row.odometer, reason: r.reading.flagReason ?? '' });
      else s.updated.push({ plate: v.plate, from: v.currentOdometer, to: row.odometer });
      s.pmGenerated.push(...r.pmGenerated);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      s.rejected.push({ plate: v.plate, km: row.odometer, current: v.currentOdometer, reason: e.message });
    }
  }
  const id = ctx.p.uuid();
  ctx.db.insert<TelematicsImport>('telematics_imports', { id, source: meta.source, messageId: meta.messageId, receivedAt: meta.receivedAt.toISOString(), filename: meta.filename, status: 'processed', summary: s });
  const issues = [
    s.flagged.length ? `${s.flagged.length} a validar (${s.flagged.map((x) => x.plate).join(', ')})` : '',
    s.rejected.length ? `${s.rejected.length} rechazados por ser menores al vigente (${s.rejected.map((x) => x.plate).join(', ')})` : '',
    s.unknownPlates.length ? `placas que no están en la flota: ${s.unknownPlates.map((x) => x.plate).join(', ')}` : '',
  ].filter(Boolean);
  if (issues.length)
    notify(ctx, { kind: 'telematics_review', permission: 'vehicle.change_status', title: 'Kilometraje Ituran: lecturas por revisar', body: `Reporte del ${ctx.p.localDay(meta.receivedAt)}: ${s.updated.length} vehículos actualizados; ${issues.join('; ')}.`, link: '#/ituran', dedupeKey: `ituran-review:${id}` });
  return { duplicate: false, id, ...s };
}

/** Revisión programada (cada 15 min): desde las 8:15 busca el reporte del día; a las 12:00 avisa si no llegó. */
export function ituranTick(ctx: Ctx, find: ReportFinder) {
  const now = ctx.p.now();
  const today = ctx.p.localDay(now);
  const hhmm = ctx.p.localTime(now);
  if (hhmm < ITURAN.start) return { skipped: 'antes de la hora de inicio' };
  const processedToday = () => ctx.db.all<TelematicsImport>('telematics_imports').some((x) => x.status === 'processed' && ctx.p.localDay(new Date(x.receivedAt)) === today);
  if (processedToday()) return { skipped: 'el reporte de hoy ya se procesó' };
  const r = checkMail(ctx, find, new Date(now.getTime() - 2 * 86_400_000));
  if (!processedToday() && hhmm >= ITURAN.deadline)
    notify(ctx, {
      kind: 'telematics_missing', permission: 'vehicle.change_status', title: 'No llegó el reporte de Ituran de hoy',
      body: `A las ${ITURAN.deadline} no se ha recibido el reporte de kilometraje de Ituran${r.error ? ` (error al leer el correo: ${r.error})` : ''}. Las alarmas de preventivo usan el último kilometraje conocido; si el reporte no llega, súbalo a mano en el CMMS.`,
      link: '#/ituran', dedupeKey: `ituran-missing:${today}`,
    });
  return r;
}

export function checkMail(ctx: Ctx, find: ReportFinder, since: Date) {
  let reports: MailReport[];
  try {
    reports = find(since);
  } catch (e) {
    return { found: 0, imported: [] as string[], error: e instanceof Error ? e.message : String(e) };
  }
  const done = new Set(ctx.db.all<TelematicsImport>('telematics_imports').map((x) => x.messageId));
  const imported: string[] = [];
  for (const m of reports.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime())) {
    if (done.has(m.messageId)) continue;
    try {
      importIturanGrid(ctx, m.grid(), { source: 'ituran_email', receivedAt: m.receivedAt, filename: m.filename, messageId: m.messageId });
      imported.push(m.messageId);
    } catch { /* ya quedó registrado como fallido y notificado */ }
  }
  return { found: reports.length, imported, error: null as string | null };
}

export function ituranStatus(ctx: Ctx) {
  need(ctx, 'vehicle.view');
  const all = ctx.db.all<TelematicsImport>('telematics_imports').sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  return { schedule: ITURAN, last: all.find((x) => x.status === 'processed') ?? null, history: all.slice(0, 30) };
}
