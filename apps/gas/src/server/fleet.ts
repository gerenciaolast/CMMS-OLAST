import { normalizePlate } from '@cmms/domain';
import { AppError } from './platform';
import { audit, inScope, need, scopedVehicle, siteName, type Ctx } from './context';
import { setVehicleStatus } from './common';
import { recomputeVehicle } from './pm';
import type { Reading, Site, SiteLog, StatusLog, Vehicle, VehicleModel, VehicleType } from './schema';

/**
 * Ingreso, edición, traslado de sede, baja y reingreso de vehículos.
 * La flota cambia: los vehículos entran y salen, y pueden pasar de una sucursal a otra en cualquier momento.
 * Cada traslado queda en el historial de sedes (site_log), que usan la disponibilidad y los reportes por sede.
 */

export interface VehicleInput {
  plate?: string; siteId?: string; make?: string; model?: string; typeCode?: string; year?: number | null; vin?: string | null; engineNumber?: string | null;
  color?: string | null; serviceType?: string | null; ownership?: string; titleHolder?: string | null; loadCapacityKg?: number | null; currentOdometer?: number | null;
  notes?: string | null; attributes?: Record<string, unknown>; startedAt?: string | null;
  /** Edición: reasignar a otra sede desde una fecha (queda en el historial de sedes). */
  transferDate?: string | null; transferReason?: string | null;
}

const OWNERSHIP = ['own', 'leasing', 'rental', 'third_party'];
const txt = (s: unknown) => (s == null || String(s).trim() === '' ? null : String(s).trim().toUpperCase());
const int = (n: unknown) => (n == null || n === '' ? null : Math.round(Number(n)));

function findOrCreateModel(ctx: Ctx, make: string, model: string, typeCode: string) {
  if (!ctx.db.get<VehicleType>('vehicle_types', typeCode)) throw new AppError('VALIDATION_ERROR', 'Tipo de vehículo inválido');
  const mk = make.trim().toUpperCase(), md = model.trim().toUpperCase();
  if (!mk || !md) throw new AppError('VALIDATION_ERROR', 'Indique marca y línea');
  // Se busca marca + línea + tipo. Nunca se modifica un modelo existente: lo comparten otros vehículos.
  const hit = ctx.db.all<VehicleModel>('vehicle_models').find((m) => m.make === mk && m.model === md && m.typeCode === typeCode);
  if (hit) return hit.id;
  const id = ctx.p.uuid();
  ctx.db.insert<VehicleModel>('vehicle_models', { id, make: mk, model: md, typeCode });
  return id;
}

function checkSite(ctx: Ctx, siteId: string | undefined) {
  const s = siteId ? ctx.db.get<Site>('sites', siteId) : undefined;
  if (!s || !s.active) throw new AppError('VALIDATION_ERROR', 'Seleccione una sede válida');
  if (!inScope(ctx.user, { siteId: s.id })) throw new AppError('FORBIDDEN', 'No tiene acceso a esa sede', 403);
  return s;
}

function fields(b: VehicleInput) {
  if (b.ownership && !OWNERSHIP.includes(b.ownership)) throw new AppError('VALIDATION_ERROR', 'Tipo de propiedad inválido');
  const year = int(b.year);
  if (year != null && (year < 1980 || year > new Date().getFullYear() + 1)) throw new AppError('VALIDATION_ERROR', 'Modelo (año) inválido');
  const out: Partial<Vehicle> = {};
  if ('year' in b) out.year = year;
  for (const k of ['vin', 'engineNumber', 'color', 'serviceType', 'titleHolder'] as const) if (k in b) out[k] = txt(b[k]);
  if ('loadCapacityKg' in b) out.loadCapacityKg = int(b.loadCapacityKg);
  if ('notes' in b) out.notes = b.notes?.trim() || null;
  if (b.ownership) out.ownership = b.ownership;
  return out;
}

/** Ingreso de un vehículo a la flota (o reingreso si la placa estuvo antes: usar reactivate). */
export function createVehicle(ctx: Ctx, b: VehicleInput) {
  need(ctx, 'vehicle.edit');
  const plate = normalizePlate(b.plate ?? '');
  if (!/^[A-Z0-9]{5,7}$/.test(plate)) throw new AppError('VALIDATION_ERROR', 'Placa inválida');
  const dup = ctx.db.all<Vehicle>('vehicles').find((v) => normalizePlate(v.plate) === plate);
  if (dup) throw new AppError('DUPLICATE', dup.status === 'retired' ? `La placa ${plate} está dada de baja: use «Reingresar» en su hoja de vida` : `La placa ${plate} ya está en la flota`, 409);
  const site = checkSite(ctx, b.siteId);
  const modelId = findOrCreateModel(ctx, b.make ?? '', b.model ?? '', b.typeCode ?? '');
  const now = ctx.p.now().toISOString();
  const since = b.startedAt && /^\d{4}-\d{2}-\d{2}/.test(b.startedAt) ? new Date(`${b.startedAt.slice(0, 10)}T00:00:00-05:00`).toISOString() : now;
  if (since > now) throw new AppError('VALIDATION_ERROR', 'La fecha de ingreso no puede ser futura');
  const km = int(b.currentOdometer);
  if (km != null && km < 0) throw new AppError('VALIDATION_ERROR', 'Kilometraje inválido');
  const v: Vehicle = {
    id: ctx.p.uuid(), plate, siteId: site.id, modelId, status: 'operational', statusReason: 'Ingreso a la flota', year: null, vin: null, engineNumber: null, color: null, serviceType: null,
    ownership: 'own', titleHolder: null, loadCapacityKg: null, criticality: null, criticalityScore: null, currentOdometer: km, lastReadingAt: km != null ? now : null, maintenancePlanId: null,
    attributes: b.attributes ?? {}, notes: null, retiredAt: null, createdAt: now, updatedAt: now, ...fields(b),
  };
  ctx.db.insert('vehicles', v);
  ctx.db.insert<StatusLog>('status_log', { id: ctx.p.uuid(), vehicleId: v.id, status: 'operational', reason: 'Ingreso a la flota', startedAt: since, endedAt: null, workOrderId: null, userId: ctx.user.id, source: 'manual' });
  ctx.db.insert<SiteLog>('site_log', { id: ctx.p.uuid(), vehicleId: v.id, siteId: site.id, startedAt: since, endedAt: null, reason: 'Ingreso a la flota', userId: ctx.user.id });
  if (km != null) ctx.db.insert<Reading>('readings', { id: ctx.p.uuid(), vehicleId: v.id, value: km, readAt: now, source: 'manual', isFlagged: false, flagReason: 'Kilometraje de ingreso', userId: ctx.user.id, createdAt: now });
  audit(ctx, 'create', 'vehicle', v.id, { plate, site: site.code });
  return { id: v.id, plate };
}

/** Edición de la ficha (licencia de tránsito, propiedad, etc.). La placa y la sede no se cambian aquí. */
export function updateVehicle(ctx: Ctx, id: string, b: VehicleInput) {
  need(ctx, 'vehicle.edit');
  const v = scopedVehicle(ctx, id);
  // Reasignación de sede desde la edición: se registra como traslado (fecha y motivo en el historial de sedes).
  if (b.siteId && b.siteId !== v.siteId) {
    if (v.status === 'retired') throw new AppError('RETIRED', 'Para cambiar la sede de un vehículo dado de baja, use «Reingresar a la flota»', 422);
    transferVehicle(ctx, id, { siteId: b.siteId, date: b.transferDate ?? null, reason: b.transferReason?.trim() || 'Reasignación de sede (edición del vehículo)' });
  }
  const patch: Partial<Vehicle> = { ...fields(b), updatedAt: ctx.p.now().toISOString() };
  if (b.currentOdometer != null && (b.currentOdometer as unknown) !== '' && Math.round(Number(b.currentOdometer)) !== v.currentOdometer) {
    // Corrección directa del kilometraje (solo administrador): queda como lectura manual y se recalcula el preventivo.
    need(ctx, 'admin.settings');
    const km = Math.round(Number(b.currentOdometer));
    if (!(km >= 0)) throw new AppError('VALIDATION_ERROR', 'Kilometraje inválido');
    const now = ctx.p.now().toISOString();
    ctx.db.insert<Reading>('readings', { id: ctx.p.uuid(), vehicleId: id, value: km, readAt: now, source: 'manual', isFlagged: false, flagReason: `Corrección del administrador (antes ${v.currentOdometer ?? '—'})`, userId: ctx.user.id, createdAt: now });
    patch.currentOdometer = km;
    patch.lastReadingAt = now;
  }
  if (b.plate != null && normalizePlate(b.plate) !== v.plate) {
    const plate = normalizePlate(b.plate);
    if (!/^[A-Z0-9]{5,7}$/.test(plate)) throw new AppError('VALIDATION_ERROR', 'Placa inválida');
    if (ctx.db.all<Vehicle>('vehicles').some((x) => x.id !== id && normalizePlate(x.plate) === plate)) throw new AppError('DUPLICATE', `La placa ${plate} ya existe`, 409);
    patch.plate = plate;
  }
  if (b.make || b.model || b.typeCode) {
    const cur = ctx.db.get<VehicleModel>('vehicle_models', v.modelId);
    patch.modelId = findOrCreateModel(ctx, b.make ?? cur?.make ?? '', b.model ?? cur?.model ?? '', b.typeCode ?? cur?.typeCode ?? '');
  }
  if (b.attributes) patch.attributes = { ...(v.attributes ?? {}), ...b.attributes };
  ctx.db.update<Vehicle>('vehicles', id, patch);
  audit(ctx, 'update', 'vehicle', id, patch);
  if (patch.currentOdometer != null) recomputeVehicle(ctx, id);
  return { id };
}

/** Traslado a otra sucursal (desde una fecha: hoy o un día pasado posterior al último traslado). */
export function transferVehicle(ctx: Ctx, id: string, b: { siteId: string; date?: string | null; reason?: string }) {
  need(ctx, 'vehicle.edit');
  const v = scopedVehicle(ctx, id);
  if (v.status === 'retired') throw new AppError('RETIRED', 'El vehículo está dado de baja', 422);
  const site = checkSite(ctx, b.siteId);
  if (site.id === v.siteId) throw new AppError('VALIDATION_ERROR', 'El vehículo ya está en esa sede');
  if (!b.reason?.trim()) throw new AppError('VALIDATION_ERROR', 'Indique el motivo del traslado');
  const now = ctx.p.now();
  const at = b.date && /^\d{4}-\d{2}-\d{2}$/.test(b.date) && b.date < ctx.p.localDay(now) ? new Date(`${b.date}T00:00:00-05:00`) : now;
  const open = ctx.db.all<SiteLog>('site_log').filter((l) => l.vehicleId === id && !l.endedAt);
  if (open.some((l) => new Date(l.startedAt) >= at)) throw new AppError('VALIDATION_ERROR', 'La fecha debe ser posterior al último traslado');
  for (const l of open) ctx.db.update<SiteLog>('site_log', l.id, { endedAt: at.toISOString() });
  if (!open.length) ctx.db.insert<SiteLog>('site_log', { id: ctx.p.uuid(), vehicleId: id, siteId: v.siteId, startedAt: v.createdAt, endedAt: at.toISOString(), reason: 'Sede anterior', userId: null });
  ctx.db.insert<SiteLog>('site_log', { id: ctx.p.uuid(), vehicleId: id, siteId: site.id, startedAt: at.toISOString(), endedAt: null, reason: b.reason.trim(), userId: ctx.user.id });
  ctx.db.update<Vehicle>('vehicles', id, { siteId: site.id, updatedAt: now.toISOString() });
  audit(ctx, 'transfer', 'vehicle', id, { from: siteName(ctx, v.siteId), to: site.name, at: at.toISOString(), reason: b.reason });
  return { siteId: site.id, site: site.name };
}

/** Reingreso de un vehículo dado de baja (vuelve operativo, opcionalmente en otra sede). */
export function reactivateVehicle(ctx: Ctx, id: string, b: { reason?: string; siteId?: string | null; currentOdometer?: number | null }) {
  need(ctx, 'vehicle.edit');
  const v = scopedVehicle(ctx, id);
  if (v.status !== 'retired') throw new AppError('VALIDATION_ERROR', 'El vehículo no está dado de baja');
  if (!b.reason?.trim()) throw new AppError('VALIDATION_ERROR', 'Indique el motivo del reingreso');
  const now = ctx.p.now().toISOString();
  if (b.siteId && b.siteId !== v.siteId) {
    const site = checkSite(ctx, b.siteId);
    for (const l of ctx.db.all<SiteLog>('site_log').filter((x) => x.vehicleId === id && !x.endedAt)) ctx.db.update<SiteLog>('site_log', l.id, { endedAt: now });
    ctx.db.insert<SiteLog>('site_log', { id: ctx.p.uuid(), vehicleId: id, siteId: site.id, startedAt: now, endedAt: null, reason: `Reingreso: ${b.reason.trim()}`, userId: ctx.user.id });
    ctx.db.update<Vehicle>('vehicles', id, { siteId: site.id });
  }
  ctx.db.update<Vehicle>('vehicles', id, { retiredAt: null });
  setVehicleStatus(ctx, id, 'operational', `Reingreso a la flota: ${b.reason.trim()}`, 'manual');
  const km = int(b.currentOdometer);
  if (km != null && km !== v.currentOdometer) {
    ctx.db.insert<Reading>('readings', { id: ctx.p.uuid(), vehicleId: id, value: km, readAt: now, source: 'manual', isFlagged: false, flagReason: 'Kilometraje de reingreso', userId: ctx.user.id, createdAt: now });
    ctx.db.update<Vehicle>('vehicles', id, { currentOdometer: km, lastReadingAt: now });
  }
  audit(ctx, 'reactivate', 'vehicle', id, b);
  return recomputeVehicle(ctx, id);
}

/** Descarta una lectura «a validar» que está mal (p. ej. un error del reporte de Ituran). */
export function rejectReading(ctx: Ctx, vehicleId: string, readingId: string, reason: string) {
  need(ctx, 'vehicle.change_status');
  scopedVehicle(ctx, vehicleId);
  const r = ctx.db.get<Reading>('readings', readingId);
  if (!r || r.vehicleId !== vehicleId || !r.isFlagged) throw new AppError('NOT_FOUND', 'Lectura a validar no encontrada', 404);
  if (!reason?.trim()) throw new AppError('VALIDATION_ERROR', 'Indique por qué se descarta');
  ctx.db.remove('readings', readingId);
  audit(ctx, 'reject_reading', 'vehicle', vehicleId, { value: r.value, readAt: r.readAt, source: r.source, reason });
  return { removed: r.value };
}

/** Historial de sedes del vehículo (más reciente primero). */
export function siteHistory(ctx: Ctx, vehicleId: string) {
  return ctx.db.all<SiteLog>('site_log').filter((l) => l.vehicleId === vehicleId).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map((l) => ({ ...l, site: siteName(ctx, l.siteId) }));
}

/** Sede en la que estaba el vehículo un día (para disponibilidad por sede). */
export function siteOnDay(logs: SiteLog[], fallback: string, dayStartMs: number) {
  const noon = dayStartMs + 12 * 3_600_000;
  const sorted = [...logs].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const hit = sorted.find((l) => new Date(l.startedAt).getTime() <= noon && (!l.endedAt || new Date(l.endedAt).getTime() > noon));
  if (hit) return hit.siteId;
  if (sorted[0] && noon < new Date(sorted[0].startedAt).getTime()) return sorted[0].siteId; // antes del primer registro
  return fallback;
}
