import { computeCriticality, documentAlert, missingVehicleFields, requiresTechnicalInspection, validateReading, validateStatusChange, vehicleStatusForDocuments, VehicleRuleError, type CriticalityCriteria } from '@cmms/domain';
import type { VehicleStatus } from '@cmms/shared';
import { AppError } from './platform';
import { audit, inScope, need, scopedVehicle, siteName, type Ctx } from './context';
import { setVehicleStatus } from './common';
import { recomputeVehicle } from './pm';
import type { SiteLog, DocumentType, Driver, Inspection, PmSchedule, Reading, StatusLog, Vehicle, VehicleDocument, VehicleDriver, VehicleModel, VehicleType, WorkOrder, WorkRequest } from './schema';

const REJECTION: Record<string, string> = {
  decreasing: 'El kilometraje es menor que el último registrado',
  negative: 'El kilometraje no es válido',
  before_previous: 'La fecha es anterior a la última lectura registrada',
};

function modelOf(ctx: Ctx, v: Vehicle) {
  const m = ctx.db.get<VehicleModel>('vehicle_models', v.modelId);
  const t = m ? ctx.db.get<VehicleType>('vehicle_types', m.typeCode) : undefined;
  return { model: m ?? null, type: t ?? null };
}

function docsOf(ctx: Ctx, v: Vehicle, today: Date) {
  const types = ctx.db.all<DocumentType>('document_types');
  const docs = ctx.db.all<VehicleDocument>('vehicle_documents').filter((d) => d.vehicleId === v.id);
  const { type } = modelOf(ctx, v);
  return types
    .filter((t) => t.code !== 'RTM' || requiresTechnicalInspection({ year: v.year, serviceType: v.serviceType, vehicleTypeCode: type?.code ?? null }, today) || docs.some((d) => d.typeCode === 'RTM'))
    .map((t) => {
      const d = docs.find((x) => x.typeCode === t.code) ?? null;
      const alert = d?.expiresAt ? documentAlert(new Date(`${d.expiresAt.slice(0, 10)}T12:00:00Z`), t.alertDays ?? [], today) : null;
      return { type: t, doc: d, level: d?.expiresAt ? alert!.level : t.isBlocking ? 'missing' : null, daysLeft: alert?.daysLeft ?? null };
    });
}

function missingOf(ctx: Ctx, v: Vehicle, today: Date) {
  const { type } = modelOf(ctx, v);
  const withExpiry = ctx.db.all<VehicleDocument>('vehicle_documents').filter((d) => d.vehicleId === v.id && d.expiresAt).map((d) => d.typeCode);
  return missingVehicleFields({ plate: v.plate, vin: v.vin, year: v.year, serviceType: v.serviceType, vehicleTypeCode: type?.code ?? null, criticality: v.criticality, currentOdometer: v.currentOdometer, loadCapacityKg: v.loadCapacityKg, documentsWithExpiry: withExpiry }, today);
}

export function listVehicles(ctx: Ctx, f: { site?: string; status?: string; q?: string } = {}) {
  need(ctx, 'vehicle.view');
  const today = ctx.p.now();
  const sched = ctx.db.all<PmSchedule>('pm_schedules');
  const rank: Record<string, number> = { overdue: 3, due: 2, upcoming: 1, ok: 0 };
  const q = (f.q ?? '').trim().toUpperCase();
  return ctx.db.all<Vehicle>('vehicles')
    .filter((v) => inScope(ctx.user, v) && (!f.site || v.siteId === f.site) && (f.status ? v.status === f.status : v.status !== 'retired') && (!q || v.plate.includes(q)))
    .map((v) => {
      const { model, type } = modelOf(ctx, v);
      const pm = sched.filter((s) => s.vehicleId === v.id).reduce<string | null>((w, s) => ((rank[s.status] ?? 0) > (rank[w ?? 'ok'] ?? 0) ? s.status : w ?? s.status), null);
      const docs = docsOf(ctx, v, today);
      return {
        id: v.id, plate: v.plate, site: siteName(ctx, v.siteId), siteId: v.siteId, model: model ? `${model.make} ${model.model}` : '—', type: type?.name ?? '—', status: v.status,
        criticality: v.criticality, currentOdometer: v.currentOdometer, lastReadingAt: v.lastReadingAt, pmStatus: pm,
        docsAlert: docs.some((d) => d.level === 'expired') ? 'expired' : docs.some((d) => d.level === 'urgent' || d.level === 'missing') ? 'warn' : null,
        missing: missingOf(ctx, v, today).length,
      };
    })
    .sort((a, b) => a.plate.localeCompare(b.plate));
}

export function vehicleDetail(ctx: Ctx, id: string) {
  need(ctx, 'vehicle.view');
  const v = scopedVehicle(ctx, id);
  const today = ctx.p.now();
  const { model, type } = modelOf(ctx, v);
  const drivers = ctx.db.all<VehicleDriver>('vehicle_drivers').filter((d) => d.vehicleId === id).map((vd) => ({ ...ctx.db.get<Driver>('drivers', vd.driverId), isPrimary: vd.isPrimary })).filter((d) => d.id);
  const by = <T extends { vehicleId: string }>(t: Parameters<typeof ctx.db.all>[0]) => ctx.db.all<T>(t).filter((x) => x.vehicleId === id);
  const orders = by<WorkOrder>('work_orders').sort((a, b) => (b.actualEnd ?? b.closedAt ?? b.createdAt).localeCompare(a.actualEnd ?? a.closedAt ?? a.createdAt));
  const canCost = ctx.user.permissions.includes('cost.view');
  return {
    vehicle: v, site: siteName(ctx, v.siteId), model, type, drivers,
    documents: docsOf(ctx, v, today),
    missing: missingOf(ctx, v, today),
    readings: by<Reading>('readings').sort((a, b) => b.readAt.localeCompare(a.readAt)).slice(0, 15),
    statusLog: by<StatusLog>('status_log').sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 10),
    orders: orders.slice(0, 40).map((o) => ({ id: o.id, number: o.number, type: o.type, status: o.status, priority: o.priority, description: o.description, date: o.actualEnd ?? o.closedAt ?? o.createdAt, odometerIn: o.odometerIn, totalCost: canCost ? o.totalCost : null })),
    totals: canCost ? { cost: orders.filter((o) => o.status === 'closed').reduce((a, o) => a + (o.totalCost || 0), 0), orders: orders.length } : null,
    openRequests: by<WorkRequest>('work_requests').filter((r) => r.status === 'new' || r.status === 'in_review').map((r) => ({ id: r.id, number: r.number, description: r.description, reportedAt: r.reportedAt, canOperate: r.canOperate })),
    sites: ctx.db.all<SiteLog>('site_log').filter((l) => l.vehicleId === id).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map((l) => ({ ...l, site: siteName(ctx, l.siteId) })),
    inspections: by<Inspection>('inspections').sort((a, b) => b.performedAt.localeCompare(a.performedAt)).slice(0, 10).map((i) => ({ id: i.id, performedAt: i.performedAt, result: i.result, odometer: i.odometer, signatureName: i.signatureName, defects: i.results.filter((r) => r.answer === 'defect').length })),
  };
}

/** Registro de kilometraje (doc 02 P2): rechaza menores; un salto anormal queda «a validar» y no mueve el vigente. */
export function recordReading(ctx: Ctx, id: string, b: { value: number; readAt?: string | null; source?: string }) {
  need(ctx, 'meter.record');
  const v = scopedVehicle(ctx, id);
  if (v.status === 'retired') throw new AppError('RETIRED', 'El vehículo está dado de baja', 422);
  const value = Math.round(Number(b.value));
  const readAt = b.readAt ? new Date(b.readAt) : ctx.p.now();
  if (Number.isNaN(readAt.getTime())) throw new AppError('VALIDATION_ERROR', 'Fecha inválida');
  if (readAt.getTime() > ctx.p.now().getTime() + 5 * 60_000) throw new AppError('FUTURE_DATE', 'La fecha de la lectura no puede ser futura', 422);
  const { type } = modelOf(ctx, v);
  const prev = ctx.db.all<Reading>('readings').filter((r) => r.vehicleId === id && !r.isFlagged).sort((a, b) => b.readAt.localeCompare(a.readAt))[0];
  const check = validateReading(value, readAt, prev ? { value: prev.value, readAt: new Date(prev.readAt) } : null, type?.maxDailyUsage ?? 1000);
  if (check.status === 'rejected') throw new AppError(`READING_${check.reason.toUpperCase()}`, REJECTION[check.reason]!, 422, { previous: prev ? { value: prev.value, readAt: prev.readAt } : null });
  const flagged = check.status === 'flagged';
  const r: Reading = {
    id: ctx.p.uuid(), vehicleId: id, value, readAt: readAt.toISOString(), source: b.source ?? 'manual', isFlagged: flagged,
    flagReason: flagged ? `Uso implícito de ${Math.round(check.impliedDailyUsage)} km por día supera el máximo del tipo (${type?.maxDailyUsage ?? 1000})` : null,
    userId: ctx.user.id === 'system' ? null : ctx.user.id, createdAt: ctx.p.now().toISOString(),
  };
  ctx.db.insert('readings', r);
  if (!flagged) ctx.db.update<Vehicle>('vehicles', id, { currentOdometer: value, lastReadingAt: r.readAt, updatedAt: r.createdAt });
  const pm = flagged ? { generated: [] as string[] } : recomputeVehicle(ctx, id);
  return { reading: r, status: check.status, pmGenerated: pm.generated };
}

/** Aprueba una lectura «a validar»: pasa a ser la vigente si es la más reciente. */
export function validateFlaggedReading(ctx: Ctx, vehicleId: string, readingId: string) {
  need(ctx, 'vehicle.change_status');
  scopedVehicle(ctx, vehicleId);
  const r = ctx.db.get<Reading>('readings', readingId);
  if (!r || r.vehicleId !== vehicleId || !r.isFlagged) throw new AppError('NOT_FOUND', 'Lectura a validar no encontrada', 404);
  ctx.db.update<Reading>('readings', readingId, { isFlagged: false, flagReason: `${r.flagReason ?? ''} · validada por ${ctx.user.fullName}` });
  const newer = ctx.db.all<Reading>('readings').some((x) => x.vehicleId === vehicleId && !x.isFlagged && x.id !== readingId && x.readAt > r.readAt);
  if (!newer) ctx.db.update<Vehicle>('vehicles', vehicleId, { currentOdometer: r.value, lastReadingAt: r.readAt });
  audit(ctx, 'validate_reading', 'vehicle', vehicleId, { readingId, value: r.value });
  return recomputeVehicle(ctx, vehicleId);
}

export function changeStatus(ctx: Ctx, id: string, b: { status: VehicleStatus; reason: string }) {
  need(ctx, 'vehicle.change_status');
  const v = scopedVehicle(ctx, id);
  try {
    validateStatusChange(v.status, b.status, { reason: b.reason, criticality: v.criticality, hasReading: v.currentOdometer != null });
  } catch (e) {
    if (e instanceof VehicleRuleError) throw new AppError(e.code, e.message, 422);
    throw e;
  }
  setVehicleStatus(ctx, id, b.status, b.reason.trim(), 'manual');
  if (b.status === 'retired') ctx.db.update<Vehicle>('vehicles', id, { retiredAt: ctx.p.localDay(ctx.p.now()) });
  audit(ctx, 'change_status', 'vehicle', id, b);
  return { status: b.status };
}

export function setCriticality(ctx: Ctx, id: string, c: CriticalityCriteria) {
  need(ctx, 'vehicle.edit');
  scopedVehicle(ctx, id);
  let r;
  try { r = computeCriticality(c); } catch { throw new AppError('VALIDATION_ERROR', 'Cada criterio debe valer 1, 2 o 3'); }
  ctx.db.update<Vehicle>('vehicles', id, { criticality: r.category, criticalityScore: { ...c, score: r.score }, updatedAt: ctx.p.now().toISOString() });
  audit(ctx, 'criticality', 'vehicle', id, { ...c, ...r });
  return r;
}

/** Documento del vehículo; un obligatorio vencido inmoviliza y su renovación lo libera (doc 02 P9). */
export function upsertDocument(ctx: Ctx, id: string, typeCode: string, b: { number?: string | null; issuer?: string | null; issuedAt?: string | null; expiresAt?: string | null }) {
  need(ctx, 'vehicle.edit');
  scopedVehicle(ctx, id);
  const t = ctx.db.get<DocumentType>('document_types', typeCode);
  if (!t) throw new AppError('NOT_FOUND', 'Tipo de documento no encontrado', 404);
  const day = (s?: string | null) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
  const existing = ctx.db.all<VehicleDocument>('vehicle_documents').find((d) => d.vehicleId === id && d.typeCode === typeCode);
  const data = { number: b.number?.trim() || null, issuer: b.issuer?.trim() || null, issuedAt: day(b.issuedAt), expiresAt: day(b.expiresAt) };
  if (existing) ctx.db.update<VehicleDocument>('vehicle_documents', existing.id, data);
  else ctx.db.insert<VehicleDocument>('vehicle_documents', { id: ctx.p.uuid(), vehicleId: id, typeCode, ...data });
  audit(ctx, 'document', 'vehicle', id, { typeCode, ...data });
  return { vehicleStatusChange: evaluateDocuments(ctx, id) };
}

/** Bloquea o libera el vehículo según sus documentos obligatorios. Devuelve el nuevo estado o null. */
export function evaluateDocuments(ctx: Ctx, id: string): VehicleStatus | null {
  const v = ctx.db.get<Vehicle>('vehicles', id)!;
  const expired = docsOf(ctx, v, ctx.p.now()).filter((d) => d.type.isBlocking && d.level === 'expired');
  const next = vehicleStatusForDocuments(v.status, expired.length);
  if (next) setVehicleStatus(ctx, id, next, next === 'out_of_service_administrative' ? `Documento vencido: ${expired.map((d) => d.type.name).join(', ')}` : 'Documentos al día', 'auto');
  return next;
}

export function setDrivers(ctx: Ctx, id: string, driverIds: string[], primaryId?: string | null) {
  need(ctx, 'vehicle.edit');
  scopedVehicle(ctx, id);
  for (const d of ctx.db.all<VehicleDriver>('vehicle_drivers').filter((x) => x.vehicleId === id)) ctx.db.remove('vehicle_drivers', d.id);
  const ids = [...new Set(driverIds)];
  ids.forEach((driverId, i) => ctx.db.insert<VehicleDriver>('vehicle_drivers', { id: ctx.p.uuid(), vehicleId: id, driverId, isPrimary: primaryId ? driverId === primaryId : i === 0 }));
  audit(ctx, 'drivers', 'vehicle', id, { driverIds: ids });
  return { drivers: ids.length };
}
