import { averageDailyUsage, computePmSchedule, OPEN_WORK_ORDER_STATUSES, resolveRoutinesToExecute, routinesResetByCompletion } from '@cmms/domain';
import { AppError } from './platform';
import { audit, inScope, need, scopedVehicle, type Ctx } from './context';
import { nextNumber, notify } from './common';
import type { Plan, PmSchedule, Reading, Routine, Vehicle, WoEvent, WorkOrder } from './schema';

/**
 * Preventivo (doc 02 P5, doc 10): lo que ocurra primero entre km y días, OT automática al 90 %,
 * rutinas anidadas (si vencen A, B y C se genera solo C), prioridad P2 si está vencida.
 * Cada OT generada dispara un correo de alarma a planificación/jefatura de la sede.
 */
const PM_LABEL: Record<string, string> = { ok: 'Al día', upcoming: 'Próximo', due: 'Por ejecutar', overdue: 'Vencido' };

function usage(ctx: Ctx, vehicleId: string, asOf: Date) {
  const rs = ctx.db.all<Reading>('readings').filter((r) => r.vehicleId === vehicleId && !r.isFlagged).map((r) => ({ value: r.value, readAt: new Date(r.readAt) }));
  return averageDailyUsage(rs, asOf);
}

export function recomputeVehicle(ctx: Ctx, vehicleId: string, asOf = ctx.p.now()) {
  const v = ctx.db.get<Vehicle>('vehicles', vehicleId);
  const schedules = ctx.db.all<PmSchedule>('pm_schedules').filter((s) => s.vehicleId === vehicleId);
  if (!v || v.status === 'retired' || !schedules.length) return { generated: [] as string[] };
  const routines = new Map(ctx.db.all<Routine>('routines').map((r) => [r.id, r]));
  const avg = usage(ctx, vehicleId, asOf);
  const openOrders = ctx.db.all<WorkOrder>('work_orders').filter((o) => o.vehicleId === vehicleId && o.pmRoutineId && OPEN_WORK_ORDER_STATUSES.includes(o.status));
  const openByRoutine = new Map(openOrders.map((o) => [o.pmRoutineId!, o.id]));

  const due: { code: string; overdue: boolean }[] = [];
  for (const s of schedules) {
    const r = routines.get(s.routineId);
    if (!r) continue;
    const res = computePmSchedule(
      { intervalDistance: r.intervalDistance, intervalDays: r.intervalDays, upcomingAtPct: r.upcomingAtPct ?? undefined, generateAtPct: r.generateAtPct ?? undefined, tolerancePct: r.tolerancePct ?? undefined },
      { lastDoneAt: new Date(s.lastDoneAt), lastDoneMeter: s.lastDoneMeter },
      { asOf, meter: v.currentOdometer ?? s.lastDoneMeter, avgDailyUsage: avg },
    );
    ctx.db.update<PmSchedule>('pm_schedules', s.id, {
      nextDueMeter: res.nextDueMeter, nextDueDate: res.nextDueDate?.toISOString() ?? null, projectedDueDate: res.projectedDueDate?.toISOString() ?? null,
      pctConsumed: Math.round(res.pctConsumed * 1000) / 1000, status: res.status, openWorkOrderId: openByRoutine.get(r.id) ?? null, computedAt: asOf.toISOString(),
    });
    if ((res.status === 'due' || res.status === 'overdue') && !openByRoutine.has(r.id)) due.push({ code: r.code, overdue: res.status === 'overdue' });
  }

  const mine = schedules.map((s) => routines.get(s.routineId)).filter((r): r is Routine => !!r);
  const byCode = new Map(mine.map((r) => [r.code, r]));
  const nested = mine.map((r) => ({ id: r.code, includes: r.includes ?? [] }));
  const covered = new Set(openOrders.flatMap((o) => {
    const r = routines.get(o.pmRoutineId!);
    return r ? routinesResetByCompletion(r.code, nested) : [];
  }));
  const toGenerate = resolveRoutinesToExecute(due.map((d) => d.code).filter((c) => !covered.has(c)), nested);
  const plan = v.maintenancePlanId ? ctx.db.get<Plan>('plans', v.maintenancePlanId) : undefined;

  const generated: WorkOrder[] = [];
  for (const code of toGenerate) {
    const r = byCode.get(code)!;
    const all = routinesResetByCompletion(code, nested).map((c) => byCode.get(c)!).filter(Boolean).sort((a, b) => a.sequence - b.sequence);
    const seen = new Set<string>();
    const tasks = all.flatMap((x) => x.tasks ?? []).filter((t) => (seen.has(t) ? false : (seen.add(t), true)));
    const overdue = all.some((x) => due.find((d) => d.code === x.code)?.overdue);
    const now = asOf.toISOString();
    const wo: WorkOrder = {
      id: ctx.p.uuid(), number: nextNumber(ctx, 'OT', asOf), vehicleId, siteId: v.siteId, type: 'PM', priority: overdue ? 'P2' : 'P3', status: 'planned', origin: 'pm',
      description: `${r.name}${plan ? ` · ${plan.name}` : ''}`, pmRoutineId: r.id, odometerIn: null, plannedStart: null, actualStart: null, actualEnd: null, closedAt: null,
      laborCost: 0, partsCost: 0, externalCost: 0, totalCost: 0, supplier: null, invoice: null, completionNotes: null, failures: [], tasks: tasks.map((t) => ({ description: t, done: false })),
      isHistorical: false, isRework: false, cancelReason: null, createdBy: null, createdAt: now,
    };
    ctx.db.insert('work_orders', wo);
    ctx.db.insert<WoEvent>('wo_events', { id: ctx.p.uuid(), workOrderId: wo.id, action: 'create', fromStatus: null, toStatus: 'planned', comment: overdue ? 'Generada automáticamente: rutina VENCIDA' : `Generada automáticamente al ${Math.round((r.generateAtPct ?? 0.9) * 100)} % del intervalo`, userId: null, at: now });
    for (const s of schedules.filter((x) => x.routineId === r.id)) ctx.db.update<PmSchedule>('pm_schedules', s.id, { openWorkOrderId: wo.id });
    generated.push(wo);
  }
  if (generated.length)
    notify(ctx, {
      kind: 'pm_due', permission: 'work_order.plan', siteId: v.siteId,
      title: `${v.plate}: preventivo ${generated.some((g) => g.priority === 'P2') ? 'VENCIDO' : 'por ejecutar'}`,
      body: `Kilometraje actual ${v.currentOdometer?.toLocaleString('es-CO') ?? '—'} km. Se generó: ${generated.map((g) => `${g.number} (${g.description}, prioridad ${g.priority})`).join('; ')}. Programe el servicio con el taller.`,
      link: `#/vehiculos/${v.id}`, dedupeKey: `pm:${generated.map((g) => g.id).join(',')}`,
    });
  return { generated: generated.map((g) => g.number) };
}

export function recomputeAll(ctx: Ctx) {
  const vehicles = ctx.db.all<Vehicle>('vehicles').filter((v) => v.status !== 'retired' && v.maintenancePlanId);
  const generated: string[] = [];
  for (const v of vehicles) generated.push(...recomputeVehicle(ctx, v.id).generated);
  return { vehicles: vehicles.length, generated };
}

/** Al cerrar una OT preventiva se reinicia la rutina ejecutada y las que incluye. */
export function onWorkOrderClosed(ctx: Ctx, wo: WorkOrder) {
  if (!wo.pmRoutineId) return;
  const routines = ctx.db.all<Routine>('routines');
  const executed = routines.find((r) => r.id === wo.pmRoutineId);
  if (!executed) return;
  const siblings = routines.filter((r) => r.planId === executed.planId);
  const reset = new Set(routinesResetByCompletion(executed.code, siblings.map((r) => ({ id: r.code, includes: r.includes ?? [] }))));
  const v = ctx.db.get<Vehicle>('vehicles', wo.vehicleId)!;
  const doneAt = wo.actualEnd ?? wo.closedAt ?? ctx.p.now().toISOString();
  const meter = wo.odometerIn ?? v.currentOdometer ?? 0;
  for (const s of ctx.db.all<PmSchedule>('pm_schedules').filter((x) => x.vehicleId === wo.vehicleId)) {
    const r = siblings.find((x) => x.id === s.routineId);
    if (r && reset.has(r.code)) ctx.db.update<PmSchedule>('pm_schedules', s.id, { lastDoneAt: doneAt, lastDoneMeter: meter, baselineEstimated: false, openWorkOrderId: null });
  }
  recomputeVehicle(ctx, wo.vehicleId);
}

// ───── Consultas y administración ─────

export function plans(ctx: Ctx) {
  const routines = ctx.db.all<Routine>('routines');
  return ctx.db.all<Plan>('plans').map((p) => ({ ...p, routines: routines.filter((r) => r.planId === p.id).sort((a, b) => a.sequence - b.sequence) }));
}

export function vehicleSchedules(ctx: Ctx, vehicleId: string) {
  const v = scopedVehicle(ctx, vehicleId);
  const routines = new Map(ctx.db.all<Routine>('routines').map((r) => [r.id, r]));
  const orders = new Map(ctx.db.all<WorkOrder>('work_orders').map((o) => [o.id, o]));
  return {
    plan: v.maintenancePlanId ? ctx.db.get<Plan>('plans', v.maintenancePlanId) ?? null : null,
    schedules: ctx.db.all<PmSchedule>('pm_schedules').filter((s) => s.vehicleId === vehicleId).map((s) => ({
      ...s, statusLabel: PM_LABEL[s.status] ?? s.status, routine: routines.get(s.routineId) ?? null, openWorkOrderNumber: s.openWorkOrderId ? orders.get(s.openWorkOrderId)?.number ?? null : null,
    })).sort((a, b) => (a.routine?.sequence ?? 0) - (b.routine?.sequence ?? 0)),
  };
}

/** Tablero de previsión: todas las rutinas de los vehículos visibles, las más urgentes primero. */
export function forecast(ctx: Ctx, statuses?: string[], site?: string) {
  need(ctx, 'work_order.view');
  const vehicles = new Map(ctx.db.all<Vehicle>('vehicles').filter((v) => v.status !== 'retired' && inScope(ctx.user, v) && (!site || v.siteId === site)).map((v) => [v.id, v]));
  const routines = new Map(ctx.db.all<Routine>('routines').map((r) => [r.id, r]));
  const orders = new Map(ctx.db.all<WorkOrder>('work_orders').map((o) => [o.id, o]));
  const rank: Record<string, number> = { overdue: 0, due: 1, upcoming: 2, ok: 3 };
  return ctx.db.all<PmSchedule>('pm_schedules')
    .filter((s) => vehicles.has(s.vehicleId) && (!statuses?.length || statuses.includes(s.status)))
    .map((s) => {
      const v = vehicles.get(s.vehicleId)!;
      const r = routines.get(s.routineId);
      return {
        id: s.id, vehicleId: v.id, plate: v.plate, siteId: v.siteId, currentOdometer: v.currentOdometer, routine: r ? `${r.code} · ${r.name}` : '—',
        status: s.status, statusLabel: PM_LABEL[s.status] ?? s.status, pctConsumed: s.pctConsumed, nextDueMeter: s.nextDueMeter, nextDueDate: s.nextDueDate,
        projectedDueDate: s.projectedDueDate, kmLeft: s.nextDueMeter != null && v.currentOdometer != null ? s.nextDueMeter - v.currentOdometer : null,
        baselineEstimated: s.baselineEstimated, openWorkOrderId: s.openWorkOrderId, openWorkOrderNumber: s.openWorkOrderId ? orders.get(s.openWorkOrderId)?.number ?? null : null,
      };
    })
    .sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || b.pctConsumed - a.pctConsumed);
}

/** Asigna un plan al vehículo. La línea base es el último PM cerrado de cada rutina; si no hay, el kilometraje actual (estimada). */
export function assignPlan(ctx: Ctx, vehicleId: string, planId: string | null) {
  need(ctx, 'pm_plan.manage');
  const v = scopedVehicle(ctx, vehicleId);
  for (const s of ctx.db.all<PmSchedule>('pm_schedules').filter((x) => x.vehicleId === vehicleId)) ctx.db.remove('pm_schedules', s.id);
  ctx.db.update<Vehicle>('vehicles', vehicleId, { maintenancePlanId: planId, updatedAt: ctx.p.now().toISOString() });
  if (planId) {
    if (!ctx.db.get<Plan>('plans', planId)) throw new AppError('NOT_FOUND', 'Plan no encontrado', 404);
    const closedPm = ctx.db.all<WorkOrder>('work_orders').filter((o) => o.vehicleId === vehicleId && o.type === 'PM' && o.status === 'closed' && o.odometerIn != null)
      .sort((a, b) => (b.odometerIn ?? 0) - (a.odometerIn ?? 0));
    for (const r of ctx.db.all<Routine>('routines').filter((x) => x.planId === planId)) {
      const last = closedPm.find((o) => o.pmRoutineId === r.id) ?? (r.sequence === 1 ? closedPm[0] : undefined);
      ctx.db.insert<PmSchedule>('pm_schedules', {
        id: ctx.p.uuid(), vehicleId, routineId: r.id, lastDoneAt: last?.actualEnd ?? last?.closedAt ?? ctx.p.now().toISOString(), lastDoneMeter: last?.odometerIn ?? v.currentOdometer ?? 0,
        baselineEstimated: !last, nextDueMeter: null, nextDueDate: null, projectedDueDate: null, pctConsumed: 0, status: 'ok', openWorkOrderId: null, computedAt: null,
      });
    }
  }
  audit(ctx, 'assign_plan', 'vehicle', vehicleId, { planId });
  return recomputeVehicle(ctx, vehicleId);
}

/** Corrige la última ejecución conocida de una rutina (línea base). */
export function setBaseline(ctx: Ctx, scheduleId: string, b: { lastDoneAt: string; lastDoneMeter: number }) {
  need(ctx, 'pm_plan.manage');
  const s = ctx.db.get<PmSchedule>('pm_schedules', scheduleId);
  if (!s) throw new AppError('NOT_FOUND', 'Rutina no encontrada', 404);
  scopedVehicle(ctx, s.vehicleId);
  if (!/^\d{4}-\d{2}-\d{2}/.test(b.lastDoneAt ?? '') || !(b.lastDoneMeter >= 0)) throw new AppError('VALIDATION_ERROR', 'Indique la fecha y el kilometraje de la última ejecución');
  ctx.db.update<PmSchedule>('pm_schedules', scheduleId, { lastDoneAt: new Date(`${b.lastDoneAt.slice(0, 10)}T12:00:00Z`).toISOString(), lastDoneMeter: Math.round(b.lastDoneMeter), baselineEstimated: false });
  audit(ctx, 'set_baseline', 'pm_schedule', scheduleId, b);
  return recomputeVehicle(ctx, s.vehicleId);
}
