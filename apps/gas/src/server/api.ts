import type { Db } from './db';
import { AppError, type Platform } from './platform';
import { need, type Ctx } from './context';
import { authenticate, changePassword, listUsers, login, logout, me, saveUser } from './auth';
import * as V from './vehicles';
import * as PM from './pm';
import * as M from './maintenance';
import * as I from './inspections';
import { importIturanGrid, ituranStatus, type ReportFinder, checkMail } from './ituran';
import * as AV from './availability';
import * as F from './fleet';
import * as PL from './plans';
import { ITURAN_SENDER } from './ituran';
import type { DocumentType, Driver, Notification, Site, VehicleModel, VehicleType } from './schema';

/**
 * Punto único de la API para la web app (google.script.run → api(token, método, argumentos)).
 * Cada método valida la sesión y sus permisos; las escrituras corren con bloqueo (ver main.ts).
 */
type Handler = (ctx: Ctx, a: Record<string, unknown>) => unknown;

export interface ApiDeps {
  db: Db; p: Platform; findReports?: ReportFinder; readGrid?: (fileBase64: string, name: string) => unknown[][];
  /** Todas las hojas de un Excel (cuadro de disponibilidad). */
  readBook?: (fileBase64: string, name: string) => AV.SheetGrid[];
  /** Crea una hoja de Google con las filas dadas y devuelve su enlace. */
  exportSheet?: (title: string, rows: (string | number)[][]) => string;
}

/** Celda de encabezado → AAAA-MM-DD (fecha de Sheets, texto ISO o número de serie de Excel). */
export function cellDay(p: Platform, v: unknown): string | null {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : p.localDay(v);
  if (typeof v === 'number' && v > 40_000 && v < 80_000) return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86_400_000).toISOString().slice(0, 10);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  return null;
}

export const READ_ONLY = new Set([
  'me', 'boot', 'catalogs', 'settings.get', 'plans.list', 'vehicles.list', 'vehicles.get', 'pm.forecast', 'pm.plans', 'pm.vehicle', 'requests.list', 'orders.list', 'orders.get',
  'availability.month', 'availability.year', 'inspections.mine', 'inspections.start', 'inspections.get', 'inspections.daily', 'ituran.status', 'notifications.list', 'users.list', 'home',
]);

const s = (a: Record<string, unknown>, k: string) => (a[k] == null ? undefined : String(a[k]));

export function handlers(deps: ApiDeps): Record<string, Handler> {
  return {
    me: (ctx) => me(ctx.db, ctx.user),
    'auth.changePassword': (ctx, a) => changePassword(ctx, String(a.current ?? ''), String(a.next ?? '')),
    catalogs: (ctx) => ({
      sites: ctx.db.all<Site>('sites').filter((x) => x.active),
      vehicleTypes: ctx.db.all<VehicleType>('vehicle_types'),
      vehicleModels: ctx.db.all<VehicleModel>('vehicle_models'),
      documentTypes: ctx.db.all<DocumentType>('document_types'),
      components: ctx.db.all('component_codes'),
      failureModes: ctx.db.all('failure_modes'),
      failureCauses: ctx.db.all('failure_causes'),
      repairActions: ctx.db.all('repair_actions'),
      priorities: ctx.db.all('priorities'),
      drivers: ctx.user.permissions.includes('vehicle.edit') ? ctx.db.all<Driver>('drivers').filter((d) => d.active) : [],
    }),
    home: (ctx, a) => home(ctx, s(a, 'site')),
    /** Arranque de la web en una sola llamada (usuario + catálogos). */
    boot: (ctx) => ({ me: me(ctx.db, ctx.user), catalogs: handlers(deps).catalogs!(ctx, {}) }),

    'vehicles.list': (ctx, a) => V.listVehicles(ctx, { site: s(a, 'site'), status: s(a, 'status'), q: s(a, 'q') }),
    'vehicles.get': (ctx, a) => ({ ...V.vehicleDetail(ctx, String(a.id)), pm: PM.vehicleSchedules(ctx, String(a.id)) }),
    'vehicles.reading': (ctx, a) => V.recordReading(ctx, String(a.id), { value: Number(a.value), readAt: s(a, 'readAt') ?? null, source: 'manual' }),
    'vehicles.validateReading': (ctx, a) => V.validateFlaggedReading(ctx, String(a.id), String(a.readingId)),
    'vehicles.status': (ctx, a) => V.changeStatus(ctx, String(a.id), { status: a.status as never, reason: String(a.reason ?? '') }),
    'vehicles.criticality': (ctx, a) => V.setCriticality(ctx, String(a.id), a.criteria as never),
    'vehicles.document': (ctx, a) => V.upsertDocument(ctx, String(a.id), String(a.typeCode), a.doc as never),
    'vehicles.drivers': (ctx, a) => V.setDrivers(ctx, String(a.id), (a.driverIds as string[]) ?? [], s(a, 'primaryId') ?? null),

    'vehicles.create': (ctx, a) => F.createVehicle(ctx, a as never),
    'vehicles.update': (ctx, a) => F.updateVehicle(ctx, String(a.id), a as never),
    'vehicles.transfer': (ctx, a) => F.transferVehicle(ctx, String(a.id), a as never),
    'vehicles.reactivate': (ctx, a) => F.reactivateVehicle(ctx, String(a.id), a as never),
    'vehicles.rejectReading': (ctx, a) => F.rejectReading(ctx, String(a.id), String(a.readingId), String(a.reason ?? '')),

    'settings.get': (ctx) => {
      need(ctx, 'admin.settings');
      const get = (k: string) => String(ctx.db.get<{ key: string; value: string }>('settings', k)?.value ?? '');
      return { extraRecipients: get('alerts.extraRecipients'), ituranFrom: get('ituran.from') || ITURAN_SENDER, includePreventiveFrom: AV.policy(ctx).includePreventiveFrom };
    },
    'settings.reload': (ctx) => { need(ctx, 'admin.settings'); ctx.db.forget?.(); return { ok: true }; },
    'settings.save': (ctx, a) => {
      need(ctx, 'admin.settings');
      const emails = String(a.extraRecipients ?? '').split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
      const bad = emails.filter((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
      if (bad.length) throw new AppError('VALIDATION_ERROR', `Correo inválido: ${bad.join(', ')}`);
      const from = String(a.ituranFrom ?? '').trim().toLowerCase();
      if (from && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(from)) throw new AppError('VALIDATION_ERROR', 'Remitente de Ituran inválido');
      for (const [key, value] of [['alerts.extraRecipients', emails.join(', ')], ['ituran.from', from]] as const) {
        if (ctx.db.get('settings', key)) ctx.db.update('settings', key, { value }); else ctx.db.insert('settings', { key, value });
      }
      return { extraRecipients: emails.join(', '), ituranFrom: from || ITURAN_SENDER };
    },

    'pm.forecast': (ctx, a) => PM.forecast(ctx, (a.statuses as string[]) ?? undefined, s(a, 'site')),
    'pm.plans': (ctx) => PM.plans(ctx),
    'pm.vehicle': (ctx, a) => PM.vehicleSchedules(ctx, String(a.id)),
    'pm.assignPlan': (ctx, a) => PM.assignPlan(ctx, String(a.id), s(a, 'planId') ?? null),
    'pm.baseline': (ctx, a) => PM.setBaseline(ctx, String(a.scheduleId), { lastDoneAt: String(a.lastDoneAt ?? ''), lastDoneMeter: Number(a.lastDoneMeter) }),
    'plans.list': (ctx) => PL.listPlans(ctx),
    'plans.save': (ctx, a) => PL.savePlan(ctx, s(a, 'id') ?? null, a as never),
    'plans.copy': (ctx, a) => PL.copyPlan(ctx, String(a.id), a as never),
    'plans.delete': (ctx, a) => PL.deletePlan(ctx, String(a.id)),
    'plans.assign': (ctx, a) => PL.assignPlanBulk(ctx, s(a, 'planId') ?? null, (a.vehicleIds as string[]) ?? []),
    'routines.save': (ctx, a) => PL.saveRoutine(ctx, s(a, 'id') ?? null, a as never),
    'routines.delete': (ctx, a) => PL.deleteRoutine(ctx, String(a.id)),
    'pm.recompute': (ctx) => { need(ctx, 'pm_plan.manage'); return PM.recomputeAll(ctx); },

    'requests.list': (ctx, a) => M.listRequests(ctx, { status: s(a, 'status'), site: s(a, 'site') }),
    'requests.create': (ctx, a) => M.createRequest(ctx, a as never),
    'requests.review': (ctx, a) => M.reviewRequest(ctx, String(a.id), a as never),
    'orders.list': (ctx, a) => M.listOrders(ctx, { status: (s(a, 'status') as never) ?? 'open', vehicleId: s(a, 'vehicleId'), site: s(a, 'site') }),
    'orders.get': (ctx, a) => M.orderDetail(ctx, String(a.id)),
    'orders.create': (ctx, a) => M.createWorkOrder(ctx, a as never),
    'orders.action': (ctx, a) => M.orderAction(ctx, String(a.id), a as never),

    'inspections.mine': (ctx) => I.myVehicles(ctx),
    'inspections.start': (ctx, a) => I.startInspection(ctx, String(a.vehicleId)),
    'inspections.submit': (ctx, a) => I.submitInspection(ctx, a as never),
    'inspections.get': (ctx, a) => I.inspectionDetail(ctx, String(a.id)),
    'inspections.daily': (ctx, a) => I.dailyCompliance(ctx, s(a, 'day'), s(a, 'site')),

    'ituran.status': (ctx) => ituranStatus(ctx),
    'ituran.upload': (ctx, a) => {
      need(ctx, 'vehicle.change_status');
      if (!deps.readGrid) throw new AppError('UNAVAILABLE', 'Lectura de archivos no disponible', 503);
      const name = String(a.filename ?? 'reporte.xls');
      if (!/\.xlsx?$/i.test(name)) throw new AppError('INVALID_FILE', 'El archivo debe ser el Excel del reporte de Ituran');
      return importIturanGrid(ctx, deps.readGrid(String(a.base64 ?? ''), name), { source: 'ituran_upload', receivedAt: ctx.p.now(), filename: name, messageId: null });
    },
    'ituran.checkMail': (ctx) => {
      need(ctx, 'vehicle.change_status');
      if (!deps.findReports) throw new AppError('UNAVAILABLE', 'Lectura del correo no disponible', 503);
      return checkMail(ctx, deps.findReports, new Date(ctx.p.now().getTime() - 3 * 86_400_000));
    },

    'availability.month': (ctx, a) => AV.monthReport(ctx, String(a.month ?? ctx.p.localDay(ctx.p.now()).slice(0, 7)), { site: s(a, 'site') }),
    'availability.year': (ctx, a) => AV.yearTrend(ctx, Number(a.year ?? ctx.p.localDay(ctx.p.now()).slice(0, 4)), { site: s(a, 'site') }),
    'availability.mark': (ctx, a) => AV.setMark(ctx, String(a.vehicleId), String(a.day), (s(a, 'mark') as AV.DayMark | undefined) ?? null, s(a, 'note') ?? null),
    'availability.policy': (ctx, a) => AV.setPolicy(ctx, a.fromYear == null || a.fromYear === '' ? null : Number(a.fromYear)),
    'availability.export': (ctx, a) => {
      if (!deps.exportSheet) throw new AppError('UNAVAILABLE', 'Exportación no disponible', 503);
      const r = AV.monthReport(ctx, String(a.month ?? ''), { site: s(a, 'site') });
      const pctTxt = (x: number | null) => (x == null ? '' : Math.round(x * 1000) / 10);
      const rows: (string | number)[][] = [
        [`Disponibilidad de flota · ${r.month} · días hábiles (lunes a sábado sin festivos) · ${r.policy.includePreventive ? 'descuenta correctivas y preventivas' : 'descuenta solo correctivas'}`],
        ['Placa', 'Sede', ...r.days, 'FDS correctivo', 'FDS preventivo', 'Disponibilidad %'],
        ...r.vehicles.map((v) => [v.plate, v.site, ...r.days.map((d) => { const m = v.marks[d]?.mark; return !m || m === 'D' ? '' : m === 'C' || m === 'P' ? `FDS-${m}` : m; }), v.c, v.p, pctTxt(v.availability)]),
        ['FLOTA', '', ...r.days.map(() => ''), r.fleet.correctiveDays, r.fleet.preventiveDays, pctTxt(r.fleet.availability)],
      ];
      return { url: deps.exportSheet(`Disponibilidad ${r.month}`, rows) };
    },
    'availability.import': (ctx, a) => {
      need(ctx, 'vehicle.change_status');
      if (!deps.readBook) throw new AppError('UNAVAILABLE', 'Lectura de archivos no disponible', 503);
      const name = String(a.filename ?? 'cuadro.xlsx');
      if (!/\.xlsx?$/i.test(name)) throw new AppError('INVALID_FILE', 'El archivo debe ser el Excel del cuadro de disponibilidad');
      return AV.importAvailabilitySheets(ctx, deps.readBook(String(a.base64 ?? ''), name), (v) => cellDay(ctx.p, v));
    },

    'notifications.list': (ctx) => ctx.db.all<Notification>('notifications').filter((n) => n.userId === ctx.user.id).sort((x, y) => y.createdAt.localeCompare(x.createdAt)).slice(0, 30),
    'users.list': (ctx) => listUsers(ctx),
    'users.save': (ctx, a) => saveUser(ctx, s(a, 'id') ?? null, a as never),
  };
}

/** Resumen del inicio: alertas que requieren atención según el rol. */
function home(ctx: Ctx, site?: string) {
  const can = (p: string) => ctx.user.permissions.includes(p as never);
  const out: Record<string, unknown> = {};
  if (can('work_order.view')) {
    const f = PM.forecast(ctx, undefined, site);
    out.pm = { overdue: f.filter((x) => x.status === 'overdue').length, due: f.filter((x) => x.status === 'due').length };
    out.pendingRequests = M.listRequests(ctx, { status: 'pending', site }).length;
    const d = I.dailyCompliance(ctx, undefined, site);
    out.daily = { expected: d.expected, done: d.done };
  }
  if (can('kpi.view')) {
    const month = ctx.p.localDay(ctx.p.now()).slice(0, 7);
    const r = AV.monthReport(ctx, month, { site });
    out.availability = { month, value: r.fleet.availability, includePreventive: r.policy.includePreventive };
  }
  if (can('vehicle.change_status')) {
    const st = ituranStatus(ctx);
    out.ituran = { last: st.last?.receivedAt ?? null };
  }
  out.notifications = ctx.db.all<Notification>('notifications').filter((n) => n.userId === ctx.user.id && Date.now() - new Date(n.createdAt).getTime() < 7 * 86_400_000).sort((x, y) => y.createdAt.localeCompare(x.createdAt)).slice(0, 5);
  return out;
}

export type ApiResult = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; details?: unknown } };

/** Ejecuta un método. Público: login. El resto exige un token de sesión vigente. */
export function dispatch(deps: ApiDeps, token: string | null, method: string, args: Record<string, unknown> = {}): ApiResult {
  try {
    if (method === 'login') return { ok: true, data: login(deps.db, deps.p, String(args.username ?? ''), String(args.password ?? '')) };
    if (method === 'logout') { if (token) logout(deps.db, deps.p, token); return { ok: true, data: null }; }
    const h = handlers(deps)[method];
    if (!h) throw new AppError('NOT_FOUND', `Método desconocido: ${method}`, 404);
    const user = authenticate(deps.db, deps.p, token);
    return { ok: true, data: JSON.parse(JSON.stringify(h({ db: deps.db, p: deps.p, user }, args ?? {}) ?? null)) };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: { code: e.code, message: e.message, details: e.details } };
    return { ok: false, error: { code: 'INTERNAL', message: 'Ocurrió un error inesperado. Intente de nuevo; si persiste, avise al administrador.', details: e instanceof Error ? e.message : String(e) } };
  }
}
