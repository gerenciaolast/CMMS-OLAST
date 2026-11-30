import { inspectionOutcome, InspectionRuleError, OPEN_WORK_ORDER_STATUSES, validateInspectionAnswers } from '@cmms/domain';
import { AppError } from './platform';
import { inScope, need, scopedVehicle, siteName, type Ctx } from './context';
import { notify } from './common';
import { createRequest, savePhotos, type PhotoInput } from './maintenance';
import { recordReading } from './vehicles';
import type { ChecklistItem, Driver, Inspection, InspectionResultRow, Vehicle, VehicleDriver, VehicleModel, WorkOrder, WorkRequest } from './schema';

/** Inspección pre-operacional (doc 02 P3): ≤ 3 minutos en el celular; defecto crítico ⇒ fuera de servicio + aviso + correo. */
const RESULT_LABEL = { fit: 'APTO', fit_with_observations: 'APTO CON OBSERVACIONES', unfit: 'NO APTO' } as const;

function driverOf(ctx: Ctx) {
  return ctx.db.all<Driver>('drivers').find((d) => d.userId === ctx.user.id && d.active) ?? null;
}

function itemsFor(ctx: Ctx, v: Vehicle) {
  const type = ctx.db.get<VehicleModel>('vehicle_models', v.modelId)?.typeCode ?? '';
  return ctx.db.all<ChecklistItem>('checklist_items')
    .filter((i) => (!i.onlyTypes?.length || i.onlyTypes.includes(type)) && !(i.excludedTypes ?? []).includes(type))
    .sort((a, b) => a.sequence - b.sequence);
}

function assertCanInspect(ctx: Ctx, vehicleId: string) {
  need(ctx, 'inspection.perform');
  const v = scopedVehicle(ctx, vehicleId);
  if (v.status === 'retired') throw new AppError('RETIRED', 'El vehículo está dado de baja', 422);
  let driverId: string | null = null;
  if (ctx.user.role === 'driver') {
    const d = driverOf(ctx);
    if (!d || !ctx.db.all<VehicleDriver>('vehicle_drivers').some((x) => x.vehicleId === vehicleId && x.driverId === d.id))
      throw new AppError('NOT_ASSIGNED', 'Usted no está habilitado como conductor de este vehículo', 403);
    driverId = d.id;
  }
  return { v, driverId };
}

/** Vehículos que el usuario puede inspeccionar (conductor: los asignados) con la inspección de hoy. */
export function myVehicles(ctx: Ctx) {
  need(ctx, 'inspection.perform');
  const today = ctx.p.localDay(ctx.p.now());
  const driver = ctx.user.role === 'driver' ? driverOf(ctx) : null;
  if (ctx.user.role === 'driver' && !driver) return [];
  const assigned = driver ? new Set(ctx.db.all<VehicleDriver>('vehicle_drivers').filter((x) => x.driverId === driver.id).map((x) => x.vehicleId)) : null;
  const inspections = ctx.db.all<Inspection>('inspections');
  return ctx.db.all<Vehicle>('vehicles')
    .filter((v) => v.status !== 'retired' && inScope(ctx.user, v) && (!assigned || assigned.has(v.id)))
    .map((v) => {
      const m = ctx.db.get<VehicleModel>('vehicle_models', v.modelId);
      const todays = inspections.filter((i) => i.vehicleId === v.id && ctx.p.localDay(new Date(i.performedAt)) === today).sort((a, b) => b.performedAt.localeCompare(a.performedAt))[0];
      return { id: v.id, plate: v.plate, status: v.status, model: m ? `${m.make} ${m.model}` : '', site: siteName(ctx, v.siteId), currentOdometer: v.currentOdometer, today: todays ? { result: todays.result, performedAt: todays.performedAt } : null };
    })
    .sort((a, b) => a.plate.localeCompare(b.plate));
}

/** Defectos de inspección con aviso todavía abierto, por ítem. */
function openDefects(ctx: Ctx, vehicleId: string) {
  const reqs = new Map(ctx.db.all<WorkRequest>('work_requests').filter((r) => r.vehicleId === vehicleId).map((r) => [r.id, r]));
  const orders = new Map(ctx.db.all<WorkOrder>('work_orders').map((o) => [o.id, o]));
  const isOpen = (r: WorkRequest) => r.status === 'new' || r.status === 'in_review' || ((r.status === 'approved' || r.status === 'merged') && !!r.workOrderId && OPEN_WORK_ORDER_STATUSES.includes((orders.get(r.workOrderId)?.status ?? 'cancelled')));
  const byItem = new Map<string, { itemId: string; comment: string | null; request: { id: string; number: string; workOrderNumber: string | null } }>();
  for (const i of ctx.db.all<Inspection>('inspections').filter((x) => x.vehicleId === vehicleId).sort((a, b) => b.performedAt.localeCompare(a.performedAt)))
    for (const r of i.results)
      if (r.answer === 'defect' && r.workRequestId && !byItem.has(r.itemId)) {
        const req = reqs.get(r.workRequestId);
        if (req && isOpen(req)) byItem.set(r.itemId, { itemId: r.itemId, comment: r.comment, request: { id: req.id, number: req.number, workOrderNumber: req.workOrderId ? orders.get(req.workOrderId)?.number ?? null : null } });
      }
  return byItem;
}

export function startInspection(ctx: Ctx, vehicleId: string) {
  const { v } = assertCanInspect(ctx, vehicleId);
  const m = ctx.db.get<VehicleModel>('vehicle_models', v.modelId);
  const items = itemsFor(ctx, v);
  if (!items.length) throw new AppError('NO_CHECKLIST', 'No hay checklist configurado para este tipo de vehículo');
  return { vehicle: { id: v.id, plate: v.plate, status: v.status, currentOdometer: v.currentOdometer, model: m ? `${m.make} ${m.model}` : '' }, items, openDefects: [...openDefects(ctx, vehicleId).values()] };
}

export interface SubmitInput {
  vehicleId: string; odometer: number; signatureName: string; durationSeconds?: number;
  answers: { itemId: string; answer: 'ok' | 'defect' | 'na'; comment?: string | null; photos?: PhotoInput[] }[];
}

export function submitInspection(ctx: Ctx, b: SubmitInput) {
  const { v, driverId } = assertCanInspect(ctx, b.vehicleId);
  if (!b.signatureName || b.signatureName.trim().length < 3) throw new AppError('VALIDATION_ERROR', 'Escriba el nombre de quien inspecciona');
  const items = itemsFor(ctx, v);
  const answers = b.answers.map((a) => ({ itemId: a.itemId, answer: a.answer, comment: a.comment ?? null, photos: a.photos?.length ?? 0 }));
  try {
    validateInspectionAnswers(items, answers);
  } catch (e) {
    if (e instanceof InspectionRuleError) throw new AppError(e.code, e.message, 422, e.details);
    throw e;
  }
  const result = inspectionOutcome(items, answers);
  // 1. Kilometraje (igual al vigente se acepta; menor se rechaza y no se guarda la inspección).
  if (v.currentOdometer == null || Math.round(b.odometer) !== v.currentOdometer) recordReading(ctx, v.id, { value: b.odometer, source: 'inspection' });
  // 2. Cada defecto crea un aviso o se liga al que ya está abierto para ese ítem.
  const open = openDefects(ctx, v.id);
  const created: string[] = [];
  const linked: string[] = [];
  const id = ctx.p.uuid();
  const results: InspectionResultRow[] = b.answers.map((a) => {
    const item = items.find((i) => i.id === a.itemId)!;
    const row: InspectionResultRow = { itemId: a.itemId, answer: a.answer, comment: a.comment?.trim() || null, photos: [], workRequestId: null, alreadyReported: false };
    if (a.answer !== 'defect') return row;
    const prev = open.get(a.itemId);
    if (prev) {
      row.workRequestId = prev.request.id;
      row.alreadyReported = true;
      row.photos = savePhotos(ctx, a.photos, `insp-${v.plate}`);
      linked.push(prev.request.number);
    } else {
      const r = createRequest(ctx, {
        vehicleId: v.id, source: 'inspection', canOperate: item.isCritical ? 'no' : 'yes', systemCode: item.componentCode,
        description: `Inspección pre-operacional: ${item.text}${row.comment ? ` — ${row.comment}` : ''}`, photos: a.photos,
      });
      row.workRequestId = r.id;
      created.push(r.number);
    }
    return row;
  });
  ctx.db.insert<Inspection>('inspections', {
    id, vehicleId: v.id, userId: ctx.user.id, driverId, performedAt: ctx.p.now().toISOString(), odometer: Math.round(b.odometer), result,
    signatureName: b.signatureName.trim(), durationSeconds: b.durationSeconds ?? null, results,
  });
  if (result === 'unfit') {
    const critical = items.filter((i) => i.isCritical && b.answers.find((a) => a.itemId === i.id)?.answer === 'defect').map((i) => i.text);
    notify(ctx, {
      kind: 'critical_defect', permission: 'work_request.review', siteId: v.siteId, title: `${v.plate} NO APTO: defecto crítico en inspección`,
      body: `El vehículo ${v.plate} quedó FUERA DE SERVICIO. Defecto(s) crítico(s): ${critical.join('; ')}. Reportó: ${b.signatureName.trim()}.`, link: `#/vehiculos/${v.id}`,
    });
  }
  return { id, result, resultLabel: RESULT_LABEL[result], createdRequests: created, linkedRequests: linked };
}

export function inspectionDetail(ctx: Ctx, id: string) {
  need(ctx, 'vehicle.view');
  const i = ctx.db.get<Inspection>('inspections', id);
  if (!i) throw new AppError('NOT_FOUND', 'Inspección no encontrada', 404);
  const v = scopedVehicle(ctx, i.vehicleId);
  const items = new Map(ctx.db.all<ChecklistItem>('checklist_items').map((x) => [x.id, x]));
  const reqs = new Map(ctx.db.all<WorkRequest>('work_requests').map((r) => [r.id, r]));
  return {
    ...i, plate: v.plate, resultLabel: RESULT_LABEL[i.result],
    results: i.results.map((r) => ({ ...r, item: items.get(r.itemId) ?? null, request: r.workRequestId ? { number: reqs.get(r.workRequestId)?.number ?? '', status: reqs.get(r.workRequestId)?.status ?? '', photos: r.alreadyReported ? [] : reqs.get(r.workRequestId)?.photos ?? [] } : null })),
  };
}

/** Cumplimiento del día (KPI 11): vehículos operativos con y sin inspección. */
export function dailyCompliance(ctx: Ctx, day?: string, site?: string) {
  need(ctx, 'work_order.view');
  const d = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : ctx.p.localDay(ctx.p.now());
  const inspections = ctx.db.all<Inspection>('inspections').filter((i) => ctx.p.localDay(new Date(i.performedAt)) === d);
  const vehicles = ctx.db.all<Vehicle>('vehicles').filter((v) => v.status !== 'retired' && inScope(ctx.user, v) && (!site || v.siteId === site)).sort((a, b) => a.plate.localeCompare(b.plate));
  const rows = vehicles.map((v) => ({
    id: v.id, plate: v.plate, site: siteName(ctx, v.siteId), status: v.status,
    inspections: inspections.filter((i) => i.vehicleId === v.id).map((i) => ({ id: i.id, result: i.result, resultLabel: RESULT_LABEL[i.result], performedAt: i.performedAt, signatureName: i.signatureName, defects: i.results.filter((r) => r.answer === 'defect').length })),
  }));
  const expected = rows.filter((r) => r.status === 'operational' || r.status === 'operational_restricted');
  const done = expected.filter((r) => r.inspections.length).length;
  return { day: d, expected: expected.length, done, compliance: expected.length ? done / expected.length : null, vehicles: rows };
}
