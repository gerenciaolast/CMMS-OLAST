import { isNonWorkingDay, normalizePlate } from '@cmms/domain';
import { UNAVAILABLE_FOR_AVAILABILITY, type VehicleStatus } from '@cmms/shared';
import { AppError } from './platform';
import { audit, inScope, need, scopedVehicle, siteName, type Ctx } from './context';
import type { AvailabilityMark, SiteLog, StatusLog, Vehicle, WorkOrder } from './schema';
import { siteOnDay } from './fleet';

/**
 * Registro de disponibilidad de la flota (doc 05 · KPI 1), con la política de OLAST:
 *  - Base: días hábiles del mes = lunes a sábado, sin domingos ni festivos de Colombia.
 *  - Un día cuenta «fuera de servicio» (FDS) si el vehículo pasó más de medio día hábil en mantenimiento o esperando repuesto.
 *  - Paradas preventivas: en 2026 NO se descuentan (igual que el cuadro que se lleva este año). Desde el año que se
 *    configure en «availability.includePreventiveFrom» sí se descuentan, sin cambiar los meses anteriores.
 *  - Siniestro y fuera de servicio administrativo se muestran en el cuadro pero no restan (se reportan aparte).
 *  - El jefe de mantenimiento puede corregir un día (queda registrado quién y por qué); el cuadro en Excel se puede importar.
 *
 * Disponibilidad = (días requeridos − días FDS que cuentan) / días requeridos, sumando vehículo-días de la flota.
 */

export type DayMark = 'D' | 'C' | 'P' | 'S' | 'A';
export const MARK_LABEL: Record<DayMark, string> = { D: 'Disponible', C: 'FDS correctivo', P: 'FDS preventivo', S: 'Siniestro', A: 'FDS administrativo' };
const PREVENTIVE_TYPES = ['PM', 'INS', 'PDM', 'CAM'];
const SETTING = 'availability.includePreventiveFrom';

/** Colombia no tiene horario de verano: el día local va de 00:00 a 24:00 en UTC−5. */
const dayStart = (day: string) => new Date(`${day}T00:00:00-05:00`).getTime();
const addDays = (day: string, n: number) => new Date(new Date(`${day}T12:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

export function policy(ctx: Ctx) {
  const raw = ctx.db.get<{ key: string; value: string }>('settings', SETTING)?.value;
  const fromYear = raw && /^\d{4}$/.test(String(raw)) ? Number(raw) : null;
  return { includePreventiveFrom: fromYear, includes: (month: string) => fromYear != null && Number(month.slice(0, 4)) >= fromYear };
}

export function setPolicy(ctx: Ctx, fromYear: number | null) {
  need(ctx, 'admin.settings');
  if (fromYear != null && !(Number.isInteger(fromYear) && fromYear >= 2027 && fromYear <= 2100))
    throw new AppError('VALIDATION_ERROR', 'Indique un año desde 2027 (el registro de 2026 se conserva sin descontar preventivos)');
  const value = fromYear == null ? '' : String(fromYear);
  if (ctx.db.get('settings', SETTING)) ctx.db.update('settings', SETTING, { value });
  else ctx.db.insert('settings', { key: SETTING, value });
  audit(ctx, 'availability_policy', 'settings', SETTING, { fromYear });
  return policy(ctx).includePreventiveFrom;
}

/** Días hábiles (AAAA-MM-DD) del mes, hasta `until` inclusive. */
export function workdays(month: string, until?: string) {
  const out: string[] = [];
  for (let d = `${month}-01`; d.slice(0, 7) === month && (!until || d <= until); d = addDays(d, 1)) if (!isNonWorkingDay(d)) out.push(d);
  return out;
}

type Interval = StatusLog & { kind: 'C' | 'P' | 'S' | 'A' | null };

function classify(woType: Map<string, string>, logs: StatusLog[]): Interval[] {
  return logs.map((l) => {
    let kind: Interval['kind'] = null;
    if (UNAVAILABLE_FOR_AVAILABILITY.includes(l.status as VehicleStatus))
      kind = PREVENTIVE_TYPES.includes(woType.get(l.workOrderId ?? '') ?? '') || /parada preventiva/i.test(l.reason ?? '') ? 'P' : 'C';
    else if (l.status === 'out_of_service_accident') kind = 'S';
    else if (l.status === 'out_of_service_administrative') kind = 'A';
    return { ...l, kind };
  });
}

/** Marca de un vehículo en un día hábil a partir de su historial de estados (null = no estaba activo ese día). */
function markFor(intervals: Interval[], day: string, now: number): DayMark | null {
  const s = dayStart(day), e = Math.min(dayStart(addDays(day, 1)), now);
  if (e <= s) return null;
  const hours: Record<string, number> = {};
  let active = 0;
  for (const i of intervals) {
    if (i.status === 'retired') continue;
    const a = Math.max(s, new Date(i.startedAt).getTime()), b = Math.min(e, i.endedAt ? new Date(i.endedAt).getTime() : now);
    if (b <= a) continue;
    active += b - a;
    if (i.kind) hours[i.kind] = (hours[i.kind] ?? 0) + (b - a);
  }
  if (!active) return null;
  const span = e - s;
  const worst = (['C', 'P', 'S', 'A'] as const).filter((k) => (hours[k] ?? 0) > 0).sort((x, y) => (hours[y] ?? 0) - (hours[x] ?? 0))[0];
  const down = (hours.C ?? 0) + (hours.P ?? 0) + (hours.S ?? 0) + (hours.A ?? 0);
  return worst && down * 2 >= span ? worst : 'D';
}

export function monthReport(ctx: Ctx, month: string, f: { site?: string } = {}) {
  need(ctx, 'kpi.view');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new AppError('VALIDATION_ERROR', 'Mes inválido (AAAA-MM)');
  const now = ctx.p.now().getTime();
  const today = ctx.p.localDay(ctx.p.now());
  const days = workdays(month, today);
  const pol = policy(ctx);
  const includePm = pol.includes(month);
  const logs = ctx.db.all<StatusLog>('status_log');
  const woType = new Map(ctx.db.all<WorkOrder>('work_orders').map((o) => [o.id, o.type]));
  const byVehicle = new Map<string, StatusLog[]>();
  for (const l of logs) (byVehicle.get(l.vehicleId) ?? byVehicle.set(l.vehicleId, []).get(l.vehicleId)!).push(l);
  const marks = ctx.db.all<AvailabilityMark>('availability_marks').filter((m) => m.day.startsWith(month));
  const siteLogs = ctx.db.all<SiteLog>('site_log');
  // La sede se toma día por día del historial de traslados: un vehículo trasladado a mitad de mes suma en cada sede sus días.
  const vehicles = ctx.db.all<Vehicle>('vehicles').filter((v) => inScope(ctx.user, v) || siteLogs.some((l) => l.vehicleId === v.id && inScope(ctx.user, { siteId: l.siteId }))).sort((a, b) => a.plate.localeCompare(b.plate));
  let required = 0, c = 0, p = 0;
  const rows = vehicles.map((v) => {
    const intervals = classify(woType, byVehicle.get(v.id) ?? []);
    const own = new Map(marks.filter((m) => m.vehicleId === v.id).map((m) => [m.day, m]));
    const vLogs = siteLogs.filter((l) => l.vehicleId === v.id);
    const sites = new Set<string>();
    const out: Record<string, { mark: DayMark; corrected: boolean; note: string | null }> = {};
    const t = { required: 0, c: 0, p: 0, s: 0, a: 0 };
    for (const d of days) {
      const site = siteOnDay(vLogs, v.siteId, dayStart(d));
      if ((f.site && site !== f.site) || !inScope(ctx.user, { siteId: site })) continue;
      const fixed = own.get(d);
      const mark = (fixed?.mark as DayMark | undefined) ?? markFor(intervals, d, now);
      if (!mark) continue;
      out[d] = { mark, corrected: !!fixed, note: fixed ? `${fixed.source === 'cuadro' ? 'Cuadro Excel' : 'Corrección'}${fixed.note ? `: ${fixed.note}` : ''}` : null };
      t.required++;
      sites.add(site);
      if (mark === 'C') t.c++; else if (mark === 'P') t.p++; else if (mark === 'S') t.s++; else if (mark === 'A') t.a++;
    }
    required += t.required; c += t.c; p += t.p;
    const lost = t.c + (includePm ? t.p : 0);
    return { id: v.id, plate: v.plate, site: [...sites].map((x) => siteName(ctx, x)).join(' → ') || siteName(ctx, v.siteId), marks: out, ...t, availability: t.required ? (t.required - lost) / t.required : null };
  }).filter((r) => r.required > 0);
  const ratio = (lost: number) => (required ? (required - lost) / required : null);
  return {
    month, days, policy: { includePreventive: includePm, includePreventiveFrom: pol.includePreventiveFrom },
    fleet: { availability: ratio(c + (includePm ? p : 0)), withoutPreventive: ratio(c), withPreventive: ratio(c + p), requiredDays: required, correctiveDays: c, preventiveDays: p, vehicles: rows.length },
    vehicles: rows,
  };
}

/** Tendencia del año: un valor por mes (hasta el mes actual). */
export function yearTrend(ctx: Ctx, year: number, f: { site?: string } = {}) {
  need(ctx, 'kpi.view');
  const current = ctx.p.localDay(ctx.p.now()).slice(0, 7);
  const out = [];
  for (let m = 1; m <= 12; m++) {
    const month = `${year}-${String(m).padStart(2, '0')}`;
    if (month > current) break;
    const r = monthReport(ctx, month, f);
    out.push({ month, ...r.fleet, includePreventive: r.policy.includePreventive });
  }
  return out;
}

/** Corrige (o quita la corrección de) un día del registro. */
export function setMark(ctx: Ctx, vehicleId: string, day: string, mark: DayMark | null, note: string | null) {
  need(ctx, 'vehicle.change_status');
  scopedVehicle(ctx, vehicleId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || isNonWorkingDay(day)) throw new AppError('VALIDATION_ERROR', 'Solo se registran días hábiles (lunes a sábado, sin festivos)');
  if (day > ctx.p.localDay(ctx.p.now())) throw new AppError('VALIDATION_ERROR', 'No se puede registrar un día futuro');
  if (mark && !(mark in MARK_LABEL)) throw new AppError('VALIDATION_ERROR', 'Marca inválida');
  if (mark && mark !== 'D' && !note?.trim()) throw new AppError('VALIDATION_ERROR', 'Indique el motivo (p. ej. la OT o el taller)');
  for (const m of ctx.db.all<AvailabilityMark>('availability_marks').filter((x) => x.vehicleId === vehicleId && x.day === day)) ctx.db.remove('availability_marks', m.id);
  if (mark) ctx.db.insert<AvailabilityMark>('availability_marks', { id: ctx.p.uuid(), vehicleId, day, mark, source: 'manual', note: note?.trim() || null, userId: ctx.user.id, at: ctx.p.now().toISOString() });
  audit(ctx, 'availability_mark', 'vehicle', vehicleId, { day, mark, note });
  return { day, mark };
}

// ───── Importación del cuadro en Excel «Cálculo de disponibilidad de flota» ─────

export interface SheetGrid { name: string; values: unknown[][] }

const text = (v: unknown) => (v == null ? '' : v instanceof Date ? v.toISOString() : String(v).trim());

/**
 * Lee el cuadro: una hoja por mes con SUCURSAL · PLACA · MANTENIMIENTO (PREVENTIVO / CORRECTIVO) · un día por columna;
 * «FDS» = fuera de servicio. `toDay` convierte la celda del encabezado en AAAA-MM-DD.
 */
export function parseAvailabilitySheets(sheets: SheetGrid[], toDay: (v: unknown) => string | null) {
  const vehicles = new Map<string, { plate: string; site: string; marked: Map<string, 'C' | 'P'>; covered: Set<string> }>();
  const months: { sheet: string; month: string; workdays: number | null; realWorkdays: number; vehicles: number; correctiveDays: number; preventiveDays: number; availability: number | null }[] = [];
  const skipped: string[] = [];
  for (const sh of sheets) {
    let hr = -1, col = -1;
    sh.values.some((row, r) => row.some((c, ci) => (text(c).toUpperCase() === 'SUCURSAL' ? ((hr = r), (col = ci), true) : false)));
    const header = sh.values[hr];
    if (!header || text(header[col + 1]).toUpperCase() !== 'PLACA') { skipped.push(sh.name); continue; }
    const days: { ci: number; day: string }[] = [];
    header.forEach((c, ci) => { const d = ci > col + 2 ? toDay(c) : null; if (d) days.push({ ci, day: d }); });
    if (!days.length) { skipped.push(sh.name); continue; }
    let programmed: number | null = null;
    for (let r = 0; r < hr && programmed == null; r++) for (const c of sh.values[r] ?? []) if (programmed == null && typeof c === 'number' && c >= 15 && c <= 31) programmed = c;
    let current: ReturnType<typeof vehicles.get> = undefined;
    const per = new Map<string, { c: number; p: number }>();
    for (let r = hr + 1; r < sh.values.length; r++) {
      const row = sh.values[r] ?? [];
      const kind = text(row[col + 2]).toUpperCase();
      if (kind !== 'PREVENTIVO' && kind !== 'CORRECTIVO') continue;
      if (kind === 'PREVENTIVO') {
        const raw = text(row[col + 1]);
        if (!raw) { current = undefined; continue; }
        const plate = normalizePlate(raw);
        current = vehicles.get(plate) ?? { plate, site: text(row[col]), marked: new Map(), covered: new Set() };
        vehicles.set(plate, current);
        days.forEach((d) => current!.covered.add(d.day));
      }
      if (!current) continue;
      for (const d of days) {
        if (text(row[d.ci]).toUpperCase() !== 'FDS') continue;
        const k = kind === 'CORRECTIVO' ? 'C' : 'P';
        if (current.marked.get(d.day) !== 'C') current.marked.set(d.day, k);
        const t = per.get(current.plate) ?? { c: 0, p: 0 };
        if (k === 'C') t.c++; else t.p++;
        per.set(current.plate, t);
      }
    }
    const plates = [...vehicles.values()].filter((v) => v.covered.has(days[0]!.day));
    const tot = [...per.values()].reduce((a, b) => ({ c: a.c + b.c, p: a.p + b.p }), { c: 0, p: 0 });
    const base = programmed ?? days.filter((x) => !isNonWorkingDay(x.day)).length;
    months.push({
      sheet: sh.name, month: days[0]!.day.slice(0, 7), workdays: programmed, realWorkdays: days.filter((x) => !isNonWorkingDay(x.day)).length, vehicles: plates.length,
      correctiveDays: tot.c, preventiveDays: tot.p,
      availability: base && plates.length ? plates.reduce((a, v) => a + Math.max(0, (base - (per.get(v.plate)?.c ?? 0)) / base), 0) / plates.length : null,
    });
  }
  return { vehicles, months, skipped };
}

/**
 * Pasa el cuadro al registro: cada día hábil cubierto queda como D, C o P (origen «cuadro»).
 * Es repetible (reemplaza lo cargado antes del cuadro) y nunca pisa una corrección manual.
 */
export function importAvailabilitySheets(ctx: Ctx, sheets: SheetGrid[], toDay: (v: unknown) => string | null) {
  need(ctx, 'vehicle.change_status');
  const parsed = parseAvailabilitySheets(sheets, toDay);
  if (!parsed.vehicles.size) throw new AppError('INVALID_FILE', 'No se encontraron hojas con el formato del cuadro (SUCURSAL · PLACA · MANTENIMIENTO · días del mes)', 422);
  const fleet = new Map(ctx.db.all<Vehicle>('vehicles').map((v) => [normalizePlate(v.plate), v]));
  const existing = ctx.db.all<AvailabilityMark>('availability_marks');
  const replace = new Set<string>();
  const manual = new Set(existing.filter((m) => m.source === 'manual').map((m) => `${m.vehicleId}|${m.day}`));
  const fresh: AvailabilityMark[] = [];
  const unknown: string[] = [];
  const at = ctx.p.now().toISOString();
  let vehicles = 0;
  for (const p of parsed.vehicles.values()) {
    const v = fleet.get(p.plate);
    if (!v) { unknown.push(p.plate); continue; }
    if (!inScope(ctx.user, v)) continue;
    vehicles++;
    for (const day of p.covered) {
      if (isNonWorkingDay(day)) continue;
      const key = `${v.id}|${day}`;
      replace.add(key);
      if (manual.has(key)) continue;
      fresh.push({ id: ctx.p.uuid(), vehicleId: v.id, day, mark: p.marked.get(day) ?? 'D', source: 'cuadro', note: null, userId: ctx.user.id, at });
    }
  }
  const kept = existing.filter((m) => m.source === 'manual' || !replace.has(`${m.vehicleId}|${m.day}`));
  ctx.db.replaceAll('availability_marks', [...kept, ...fresh] as never);
  audit(ctx, 'availability_import', 'availability_marks', 'cuadro', { vehicles, days: fresh.length });
  const warnings = parsed.months.filter((m) => m.workdays != null && m.workdays !== m.realWorkdays)
    .map((m) => `${m.month}: el cuadro usa ${m.workdays} días programados y el mes tiene ${m.realWorkdays} días hábiles (lunes a sábado sin festivos). El CMMS calcula con ${m.realWorkdays}.`);
  if (unknown.length) warnings.push(`Placas que no están en la flota: ${unknown.join(', ')}`);
  if (parsed.skipped.length) warnings.push(`Hojas omitidas (sin el formato del cuadro): ${parsed.skipped.join(', ')}`);
  return { months: parsed.months, vehicles, days: fresh.length, warnings };
}
