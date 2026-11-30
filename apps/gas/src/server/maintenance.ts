import {
  ACTIVE_WORK_ORDER_STATUSES, applyWorkOrderAction, availableActions, findReworkOrigin, isFailureCodingComplete, suggestPriority, vehicleStatusForRequest,
  vehicleStatusForWorkOrderEvent, WorkOrderTransitionError, type WorkOrderAction,
} from '@cmms/domain';
import { CORRECTIVE_WORK_ORDER_TYPES, HOLD_REASONS, type Criticality, type FailureConsequence, type WorkOrderType } from '@cmms/shared';
import { AppError } from './platform';
import { audit, inScope, need, scopedVehicle, siteName, type Ctx } from './context';
import { nextNumber, notify, setVehicleStatus } from './common';
import { onWorkOrderClosed } from './pm';
import { recordReading } from './vehicles';
import type { Vehicle, WoEvent, WorkOrder, WorkRequest } from './schema';

/** Avisos de falla y órdenes de trabajo (doc 02 P4 y P7). */

export interface PhotoInput { name: string; mimeType: string; base64: string }

export function savePhotos(ctx: Ctx, photos: PhotoInput[] | undefined, prefix: string) {
  const list = (photos ?? []).slice(0, 3);
  for (const ph of list) {
    if (!/^image\/(jpeg|png|webp)$/.test(ph.mimeType)) throw new AppError('INVALID_FILE', 'Las fotos deben ser JPG, PNG o WebP');
    if (ph.base64.length > 8 * 1024 * 1024 * 1.37) throw new AppError('FILE_TOO_LARGE', 'Cada foto debe pesar menos de 8 MB');
  }
  return list.map((ph, i) => ctx.p.saveImage(`${prefix}-${i + 1}-${ph.name}`, ph.mimeType, ph.base64));
}

export interface RequestInput { vehicleId: string; description: string; systemCode?: string | null; canOperate: 'yes' | 'restricted' | 'no'; consequence?: FailureConsequence | null; odometer?: number | null; photos?: PhotoInput[]; source?: string }

export function createRequest(ctx: Ctx, b: RequestInput) {
  need(ctx, 'work_request.create');
  const v = scopedVehicle(ctx, b.vehicleId);
  if (v.status === 'retired') throw new AppError('RETIRED', 'El vehículo está dado de baja', 422);
  if (!b.description || b.description.trim().length < 5) throw new AppError('VALIDATION_ERROR', 'Describa la falla (al menos 5 caracteres)');
  if (!['yes', 'restricted', 'no'].includes(b.canOperate)) throw new AppError('VALIDATION_ERROR', 'Indique si el vehículo puede operar');
  let readingNote: string | null = null;
  if (b.odometer) {
    try { recordReading(ctx, v.id, { value: b.odometer, source: b.source === 'inspection' ? 'inspection' : 'manual' }); } catch (e) { readingNote = e instanceof AppError ? e.message : null; }
  }
  const now = ctx.p.now().toISOString();
  const number = nextNumber(ctx, 'AV');
  const id = ctx.p.uuid();
  const priority = b.consequence && v.criticality ? suggestPriority(b.consequence, v.criticality as Criticality) : b.canOperate === 'no' ? 'P2' : null;
  const r: WorkRequest = {
    id, number, vehicleId: v.id, source: b.source ?? 'driver', description: b.description.trim(), systemCode: b.systemCode || null, canOperate: b.canOperate, consequence: b.consequence ?? null,
    priority, status: 'new', odometer: b.odometer ?? null, workOrderId: null, reportedBy: ctx.user.id === 'system' ? null : ctx.user.id, reportedAt: now, reviewedBy: null, reviewedAt: null, rejectionReason: null,
    photos: savePhotos(ctx, b.photos, number),
  };
  ctx.db.insert('work_requests', r);
  const next = vehicleStatusForRequest(b.canOperate, v.status);
  if (next) setVehicleStatus(ctx, v.id, next, `Aviso ${number}: ${r.description.slice(0, 80)}`, 'auto');
  notify(ctx, {
    kind: b.canOperate === 'no' ? 'critical_request' : 'new_request', permission: 'work_request.review', siteId: v.siteId,
    title: `${v.plate}: aviso de falla ${number}${b.canOperate === 'no' ? ' · NO PUEDE OPERAR' : ''}`,
    body: `${r.description}${priority ? ` · prioridad sugerida ${priority}` : ''}. Reportó: ${ctx.user.fullName}.`, link: `#/avisos`,
  });
  audit(ctx, 'create', 'work_request', id, { number, vehicleId: v.id, canOperate: b.canOperate });
  return { id, number, priority, vehicleStatus: next, readingNote };
}

export function listRequests(ctx: Ctx, f: { status?: string; site?: string } = {}) {
  need(ctx, 'work_request.create');
  const vehicles = new Map(ctx.db.all<Vehicle>('vehicles').map((v) => [v.id, v]));
  const orders = new Map(ctx.db.all<WorkOrder>('work_orders').map((o) => [o.id, o]));
  const mineOnly = !ctx.user.permissions.includes('work_request.review');
  return ctx.db.all<WorkRequest>('work_requests')
    .filter((r) => { const v = vehicles.get(r.vehicleId); return v && inScope(ctx.user, v) && (!f.site || v.siteId === f.site) && (!mineOnly || r.reportedBy === ctx.user.id) && (!f.status || (f.status === 'pending' ? r.status === 'new' || r.status === 'in_review' : r.status === f.status)); })
    .sort((a, b) => b.reportedAt.localeCompare(a.reportedAt)).slice(0, 200)
    .map((r) => ({ ...r, plate: vehicles.get(r.vehicleId)!.plate, site: siteName(ctx, vehicles.get(r.vehicleId)!.siteId), workOrderNumber: r.workOrderId ? orders.get(r.workOrderId)?.number ?? null : null }));
}

/** Revisión del aviso: aprobar (crea OT o se agrupa a una abierta) o rechazar con motivo. */
export function reviewRequest(ctx: Ctx, id: string, b: { action: 'approve' | 'reject'; priority?: string; type?: WorkOrderType; reason?: string; mergeInto?: string | null }) {
  need(ctx, 'work_request.review');
  const r = ctx.db.get<WorkRequest>('work_requests', id);
  if (!r) throw new AppError('NOT_FOUND', 'Aviso no encontrado', 404);
  const v = scopedVehicle(ctx, r.vehicleId);
  if (r.status !== 'new' && r.status !== 'in_review') throw new AppError('ALREADY_REVIEWED', 'El aviso ya fue revisado', 422);
  const now = ctx.p.now().toISOString();
  if (b.action === 'reject') {
    if (!b.reason?.trim()) throw new AppError('VALIDATION_ERROR', 'Indique el motivo del rechazo');
    ctx.db.update<WorkRequest>('work_requests', id, { status: 'rejected', rejectionReason: b.reason.trim(), reviewedBy: ctx.user.id, reviewedAt: now });
    audit(ctx, 'reject', 'work_request', id, { reason: b.reason });
    return { status: 'rejected' };
  }
  if (b.mergeInto) {
    const wo = ctx.db.get<WorkOrder>('work_orders', b.mergeInto);
    if (!wo || wo.vehicleId !== v.id || ['closed', 'cancelled'].includes(wo.status)) throw new AppError('VALIDATION_ERROR', 'La OT para agrupar debe ser una OT abierta del mismo vehículo');
    ctx.db.update<WorkRequest>('work_requests', id, { status: 'merged', workOrderId: wo.id, reviewedBy: ctx.user.id, reviewedAt: now });
    return { status: 'merged', workOrderId: wo.id, number: wo.number };
  }
  const type = b.type ?? (r.canOperate === 'no' ? 'CE' : 'CP');
  const wo = newWorkOrder(ctx, v, { type, priority: b.priority ?? r.priority ?? 'P3', origin: 'request', description: r.description, odometerIn: r.odometer });
  ctx.db.update<WorkRequest>('work_requests', id, { status: 'approved', workOrderId: wo.id, priority: wo.priority, reviewedBy: ctx.user.id, reviewedAt: now });
  audit(ctx, 'approve', 'work_request', id, { workOrder: wo.number });
  return { status: 'approved', workOrderId: wo.id, number: wo.number };
}

function newWorkOrder(ctx: Ctx, v: Vehicle, b: { type: string; priority: string; origin: string; description: string; odometerIn?: number | null }): WorkOrder {
  const now = ctx.p.now().toISOString();
  const wo: WorkOrder = {
    id: ctx.p.uuid(), number: nextNumber(ctx, 'OT'), vehicleId: v.id, siteId: v.siteId, type: b.type, priority: b.priority, status: 'planned', origin: b.origin, description: b.description,
    pmRoutineId: null, odometerIn: b.odometerIn ?? null, plannedStart: null, actualStart: null, actualEnd: null, closedAt: null, laborCost: 0, partsCost: 0, externalCost: 0, totalCost: 0,
    supplier: null, invoice: null, completionNotes: null, failures: [], tasks: [], isHistorical: false, isRework: false, cancelReason: null, createdBy: ctx.user.id, createdAt: now,
  };
  ctx.db.insert('work_orders', wo);
  event(ctx, wo.id, 'create', null, 'planned', null);
  return wo;
}

export function createWorkOrder(ctx: Ctx, b: { vehicleId: string; type: WorkOrderType; priority: string; description: string }) {
  need(ctx, 'work_order.plan');
  const v = scopedVehicle(ctx, b.vehicleId);
  if (!b.description?.trim()) throw new AppError('VALIDATION_ERROR', 'Describa el trabajo');
  const wo = newWorkOrder(ctx, v, { type: b.type, priority: b.priority || 'P3', origin: 'manual', description: b.description.trim() });
  return { id: wo.id, number: wo.number };
}

function event(ctx: Ctx, workOrderId: string, action: string, fromStatus: string | null, toStatus: string | null, comment: string | null) {
  ctx.db.insert<WoEvent>('wo_events', { id: ctx.p.uuid(), workOrderId, action, fromStatus, toStatus, comment, userId: ctx.user.id === 'system' ? null : ctx.user.id, at: ctx.p.now().toISOString() });
}

export function listOrders(ctx: Ctx, f: { status?: 'open' | 'closed' | 'all'; vehicleId?: string; site?: string } = {}) {
  need(ctx, 'work_order.view');
  const vehicles = new Map(ctx.db.all<Vehicle>('vehicles').map((v) => [v.id, v]));
  const canCost = ctx.user.permissions.includes('cost.view');
  const open = (o: WorkOrder) => !['closed', 'cancelled'].includes(o.status);
  return ctx.db.all<WorkOrder>('work_orders')
    .filter((o) => { const v = vehicles.get(o.vehicleId); return v && inScope(ctx.user, v) && (!f.site || o.siteId === f.site) && (!f.vehicleId || o.vehicleId === f.vehicleId) && (f.status === 'all' || (f.status === 'closed' ? !open(o) : open(o))); })
    .sort((a, b) => (f.status === 'closed' ? (b.closedAt ?? '').localeCompare(a.closedAt ?? '') : a.priority.localeCompare(b.priority) || a.createdAt.localeCompare(b.createdAt)))
    .slice(0, 300)
    .map((o) => ({ id: o.id, number: o.number, plate: vehicles.get(o.vehicleId)!.plate, vehicleId: o.vehicleId, site: siteName(ctx, o.siteId), type: o.type, priority: o.priority, status: o.status, origin: o.origin, description: o.description, createdAt: o.createdAt, closedAt: o.closedAt, totalCost: canCost ? o.totalCost : null }));
}

export function orderDetail(ctx: Ctx, id: string) {
  need(ctx, 'work_order.view');
  const o = ctx.db.get<WorkOrder>('work_orders', id);
  if (!o) throw new AppError('NOT_FOUND', 'OT no encontrada', 404);
  const v = scopedVehicle(ctx, o.vehicleId);
  const canCost = ctx.user.permissions.includes('cost.view');
  return {
    order: canCost ? o : { ...o, laborCost: null, partsCost: null, externalCost: null, totalCost: null },
    plate: v.plate, vehicleStatus: v.status, site: siteName(ctx, o.siteId), currentOdometer: v.currentOdometer,
    actions: availableActions(o.status), holdReasons: HOLD_REASONS, requiresCoding: CORRECTIVE_WORK_ORDER_TYPES.includes(o.type as WorkOrderType),
    events: ctx.db.all<WoEvent>('wo_events').filter((e) => e.workOrderId === id).sort((a, b) => a.at.localeCompare(b.at)),
    requests: ctx.db.all<WorkRequest>('work_requests').filter((r) => r.workOrderId === id).map((r) => ({ id: r.id, number: r.number, description: r.description, photos: r.photos })),
  };
}

export interface OrderActionInput {
  action: WorkOrderAction; comment?: string; holdReason?: string; cancelReason?: string; plannedStart?: string; odometerIn?: number;
  failures?: WorkOrder['failures']; tasks?: WorkOrder['tasks']; laborCost?: number; partsCost?: number; externalCost?: number; supplier?: string; invoice?: string; completionNotes?: string;
}

/** Ejecuta una acción del ciclo de la OT con la máquina de estados del dominio y sus efectos en el vehículo. */
export function orderAction(ctx: Ctx, id: string, b: OrderActionInput) {
  const o = ctx.db.get<WorkOrder>('work_orders', id);
  if (!o) throw new AppError('NOT_FOUND', 'OT no encontrada', 404);
  const v = scopedVehicle(ctx, o.vehicleId);
  need(ctx, b.action === 'close' ? 'work_order.close' : ['schedule', 'cancel'].includes(b.action) ? 'work_order.plan' : 'work_order.execute');
  const now = ctx.p.now().toISOString();
  const patch: Partial<WorkOrder> = {};
  if (b.action === 'complete') {
    // Datos de cierre técnico: codificación, tareas, costos.
    if (b.failures) patch.failures = b.failures.filter((f) => f.componentCode);
    if (b.tasks) patch.tasks = b.tasks;
    for (const k of ['laborCost', 'partsCost', 'externalCost'] as const) if (b[k] != null) patch[k] = Math.max(0, Math.round(Number(b[k])));
    if (b.supplier !== undefined) patch.supplier = b.supplier?.trim() || null;
    if (b.invoice !== undefined) patch.invoice = b.invoice?.trim() || null;
    if (b.completionNotes !== undefined) patch.completionNotes = b.completionNotes?.trim() || null;
    patch.totalCost = (patch.laborCost ?? o.laborCost) + (patch.partsCost ?? o.partsCost) + (patch.externalCost ?? o.externalCost);
  }
  const merged = { ...o, ...patch };
  let to;
  try {
    to = applyWorkOrderAction(
      { type: o.type as WorkOrderType, status: o.status, hasCompleteFailureCoding: isFailureCodingComplete(merged.failures), pendingTasks: merged.tasks.filter((t) => !t.done).length },
      b.action, { holdReason: b.holdReason, cancelReason: b.cancelReason },
    );
  } catch (e) {
    if (e instanceof WorkOrderTransitionError) throw new AppError(e.code, e.message, 422);
    throw e;
  }
  if (b.action === 'schedule' && b.plannedStart) patch.plannedStart = new Date(b.plannedStart).toISOString();
  if (b.action === 'start') {
    patch.actualStart = o.actualStart ?? now;
    if (b.odometerIn) {
      patch.odometerIn = Math.round(b.odometerIn);
      try { recordReading(ctx, v.id, { value: b.odometerIn, source: 'work_order' }); } catch { /* el km de la OT queda aunque la lectura no aplique */ }
    } else if (o.odometerIn == null) patch.odometerIn = v.currentOdometer;
  }
  if (b.action === 'complete') patch.actualEnd = now;
  if (b.action === 'close') {
    patch.closedAt = now;
    if (CORRECTIVE_WORK_ORDER_TYPES.includes(o.type as WorkOrderType)) {
      const history = ctx.db.all<WorkOrder>('work_orders').filter((x) => x.id !== id && x.vehicleId === o.vehicleId && x.status === 'closed' && CORRECTIVE_WORK_ORDER_TYPES.includes(x.type as WorkOrderType))
        .map((x) => ({ workOrderId: x.id, vehicleId: x.vehicleId, componentCodes: x.failures.map((f) => f.componentCode), closedAt: new Date(x.actualEnd ?? x.closedAt!), odometerOut: x.odometerIn ?? 0 }));
      patch.isRework = !!findReworkOrigin({ vehicleId: o.vehicleId, componentCodes: o.failures.map((f) => f.componentCode), openedAt: new Date(o.actualStart ?? o.createdAt), odometer: o.odometerIn ?? v.currentOdometer ?? 0 }, history);
    }
  }
  if (b.action === 'cancel') patch.cancelReason = b.cancelReason!.trim();
  patch.status = to;
  const updated = ctx.db.update<WorkOrder>('work_orders', id, patch);
  event(ctx, id, b.action, o.status, to, b.comment ?? b.holdReason ?? b.cancelReason ?? null);

  // Estado del vehículo (doc 02 P8).
  const kind = b.action === 'start' ? 'start' : b.action === 'hold' ? 'hold' : b.action === 'resume' ? 'resume' : b.action === 'close' ? 'close' : b.action === 'cancel' ? 'cancel' : null;
  if (kind) {
    const others = ctx.db.all<WorkOrder>('work_orders').filter((x) => x.vehicleId === v.id && x.id !== id && ACTIVE_WORK_ORDER_STATUSES.includes(x.status)).length;
    const fresh = ctx.db.get<Vehicle>('vehicles', v.id)!;
    const next = vehicleStatusForWorkOrderEvent(fresh.status, kind, { holdReason: b.holdReason, otherActiveOrders: others });
    if (next) setVehicleStatus(ctx, v.id, next, `OT ${o.number}: ${b.action === 'start' ? 'ingreso a taller' : b.action === 'close' ? 'trabajo cerrado' : b.action === 'cancel' ? 'OT cancelada' : b.holdReason ?? 'reanudada'}`, 'auto', id);
  }
  if (b.action === 'close') onWorkOrderClosed(ctx, updated);
  audit(ctx, b.action, 'work_order', id, { from: o.status, to });
  return { status: to, isRework: updated.isRework };
}
