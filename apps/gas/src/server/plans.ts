import { AppError } from './platform';
import { audit, inScope, need, type Ctx } from './context';
import { assignPlan, recomputeVehicle } from './pm';
import type { PmSchedule, Plan, Routine, Vehicle, WorkOrder } from './schema';

/**
 * Administración de los planes de mantenimiento preventivo (permiso pm_plan.manage):
 * crear, copiar, editar y eliminar planes y rutinas, y asignarlos a varios vehículos.
 * Al cambiar una rutina se recalculan los vehículos que tienen el plan (las OT ya generadas no se tocan).
 */

const CODE = /^[A-Z0-9-]{1,12}$/;
const clean = (s: unknown) => String(s ?? '').trim();
const posInt = (n: unknown) => (n == null || n === '' ? null : Math.round(Number(n)));

function vehiclesWith(ctx: Ctx, planId: string) {
  return ctx.db.all<Vehicle>('vehicles').filter((v) => v.maintenancePlanId === planId && v.status !== 'retired');
}

function recomputePlan(ctx: Ctx, planId: string) {
  const generated: string[] = [];
  for (const v of vehiclesWith(ctx, planId)) generated.push(...recomputeVehicle(ctx, v.id).generated);
  return generated;
}

export function listPlans(ctx: Ctx) {
  need(ctx, 'work_order.view');
  const routines = ctx.db.all<Routine>('routines');
  const vehicles = ctx.db.all<Vehicle>('vehicles').filter((v) => v.status !== 'retired');
  return ctx.db.all<Plan>('plans').sort((a, b) => a.code.localeCompare(b.code)).map((p) => ({
    ...p,
    routines: routines.filter((r) => r.planId === p.id).sort((a, b) => a.sequence - b.sequence),
    vehicles: vehicles.filter((v) => v.maintenancePlanId === p.id && inScope(ctx.user, v)).map((v) => ({ id: v.id, plate: v.plate })).sort((a, b) => a.plate.localeCompare(b.plate)),
  }));
}

export function savePlan(ctx: Ctx, id: string | null, b: { code?: string; name?: string; description?: string | null }) {
  need(ctx, 'pm_plan.manage');
  const code = clean(b.code).toUpperCase(), name = clean(b.name);
  if (!/^[A-Z0-9-]{2,20}$/.test(code)) throw new AppError('VALIDATION_ERROR', 'Código del plan: 2 a 20 letras, números o guion (ej.: CAM-6K)');
  if (name.length < 3) throw new AppError('VALIDATION_ERROR', 'Escriba el nombre del plan');
  if (ctx.db.all<Plan>('plans').some((p) => p.code === code && p.id !== id)) throw new AppError('DUPLICATE', `Ya existe un plan con el código ${code}`, 409);
  const data = { code, name, description: clean(b.description) || null };
  if (id) {
    if (!ctx.db.get<Plan>('plans', id)) throw new AppError('NOT_FOUND', 'Plan no encontrado', 404);
    ctx.db.update<Plan>('plans', id, data);
    audit(ctx, 'update', 'plan', id, data);
    return { id };
  }
  const plan: Plan = { id: ctx.p.uuid(), ...data };
  ctx.db.insert('plans', plan);
  audit(ctx, 'create', 'plan', plan.id, data);
  return { id: plan.id };
}

/** Copia un plan con todas sus rutinas (para ajustar uno nuevo a partir de otro). */
export function copyPlan(ctx: Ctx, id: string, b: { code?: string; name?: string }) {
  need(ctx, 'pm_plan.manage');
  const src = ctx.db.get<Plan>('plans', id);
  if (!src) throw new AppError('NOT_FOUND', 'Plan no encontrado', 404);
  const created = savePlan(ctx, null, { code: b.code, name: b.name, description: src.description });
  for (const r of ctx.db.all<Routine>('routines').filter((x) => x.planId === id))
    ctx.db.insert<Routine>('routines', { ...r, id: ctx.p.uuid(), planId: created.id, includes: [...(r.includes ?? [])], tasks: [...(r.tasks ?? [])] });
  return created;
}

export function deletePlan(ctx: Ctx, id: string) {
  need(ctx, 'pm_plan.manage');
  const plan = ctx.db.get<Plan>('plans', id);
  if (!plan) throw new AppError('NOT_FOUND', 'Plan no encontrado', 404);
  const using = vehiclesWith(ctx, id);
  if (using.length) throw new AppError('IN_USE', `El plan está asignado a ${using.length} vehículo(s) (${using.map((v) => v.plate).join(', ')}). Asígneles otro plan antes de eliminarlo.`, 422);
  const routineIds = new Set(ctx.db.all<Routine>('routines').filter((r) => r.planId === id).map((r) => r.id));
  if (ctx.db.all<WorkOrder>('work_orders').some((o) => o.pmRoutineId && routineIds.has(o.pmRoutineId)))
    throw new AppError('IN_USE', 'El plan tiene OT en el historial: no se puede eliminar (puede dejarlo sin vehículos asignados).', 422);
  for (const r of routineIds) ctx.db.remove('routines', r);
  ctx.db.remove('plans', id);
  audit(ctx, 'delete', 'plan', id, { code: plan.code });
  return { deleted: plan.code };
}

export interface RoutineInput {
  planId?: string; code?: string; name?: string; sequence?: number; intervalDistance?: number | null; intervalDays?: number | null; includes?: string[]; tasks?: string[] | string; estimatedHours?: number | null;
  /** En porcentaje (80 = 80 %). */
  upcomingPct?: number | string | null; generatePct?: number | string | null; tolerancePct?: number | string | null;
}

const pctOf = (v: unknown) => (v == null || v === '' ? null : Number(String(v).replace(',', '.')));

export function saveRoutine(ctx: Ctx, id: string | null, b: RoutineInput) {
  need(ctx, 'pm_plan.manage');
  const existing = id ? ctx.db.get<Routine>('routines', id) : undefined;
  if (id && !existing) throw new AppError('NOT_FOUND', 'Rutina no encontrada', 404);
  const planId = existing?.planId ?? clean(b.planId);
  if (!ctx.db.get<Plan>('plans', planId)) throw new AppError('NOT_FOUND', 'Plan no encontrado', 404);
  const siblings = ctx.db.all<Routine>('routines').filter((r) => r.planId === planId && r.id !== id);
  const code = clean(b.code ?? existing?.code).toUpperCase();
  if (!CODE.test(code)) throw new AppError('VALIDATION_ERROR', 'Código de la rutina: 1 a 12 letras o números (ej.: A, B, C)');
  if (siblings.some((r) => r.code === code)) throw new AppError('DUPLICATE', `El plan ya tiene la rutina ${code}`, 409);
  const name = clean(b.name ?? existing?.name);
  if (name.length < 2) throw new AppError('VALIDATION_ERROR', 'Escriba el nombre de la rutina');
  const km = posInt(b.intervalDistance), days = posInt(b.intervalDays);
  if ((km == null || km <= 0) && (days == null || days <= 0)) throw new AppError('VALIDATION_ERROR', 'Indique el intervalo en kilómetros, en días o en ambos (lo que ocurra primero)');
  if ((km != null && (km < 100 || km > 1_000_000)) || (days != null && (days < 1 || days > 3650))) throw new AppError('VALIDATION_ERROR', 'Intervalo fuera de rango');
  const includes = [...new Set((b.includes ?? []).map((c) => clean(c).toUpperCase()).filter(Boolean))];
  const unknown = includes.filter((c) => c === code || !siblings.some((r) => r.code === c));
  if (unknown.length) throw new AppError('VALIDATION_ERROR', `Rutinas incluidas inválidas: ${unknown.join(', ')}`);
  const tasks = (Array.isArray(b.tasks) ? b.tasks : String(b.tasks ?? '').split('\n')).map((t) => clean(t)).filter(Boolean);
  if (!tasks.length) throw new AppError('VALIDATION_ERROR', 'Escriba al menos una tarea (una por línea)');
  const hours = b.estimatedHours == null || (b.estimatedHours as unknown) === '' ? null : Math.round(Number(b.estimatedHours) * 10) / 10;
  const up = pctOf(b.upcomingPct) ?? (existing?.upcomingAtPct != null ? existing.upcomingAtPct * 100 : 80);
  const gen = pctOf(b.generatePct) ?? (existing?.generateAtPct != null ? existing.generateAtPct * 100 : 90);
  const tol = pctOf(b.tolerancePct) ?? (existing?.tolerancePct != null ? existing.tolerancePct * 100 : 10);
  if ([up, gen, tol].some((x) => !Number.isFinite(x))) throw new AppError('VALIDATION_ERROR', 'Los porcentajes deben ser números');
  if (!(gen >= 50 && gen <= 100)) throw new AppError('VALIDATION_ERROR', 'La OT se genera entre el 50 % y el 100 % del intervalo');
  if (!(up >= 30 && up < gen)) throw new AppError('VALIDATION_ERROR', 'La alarma «próximo» debe ser menor que el % de generación de la OT (y al menos 30 %)');
  if (!(tol >= 0 && tol <= 50)) throw new AppError('VALIDATION_ERROR', 'La tolerancia debe estar entre 0 % y 50 %');
  const data = {
    upcomingAtPct: Math.round(up * 10) / 1000, generateAtPct: Math.round(gen * 10) / 1000, tolerancePct: Math.round(tol * 10) / 1000,
    code, name, sequence: posInt(b.sequence) ?? existing?.sequence ?? siblings.length + 1, intervalDistance: km && km > 0 ? km : null, intervalDays: days && days > 0 ? days : null,
    includes, tasks, estimatedHours: hours,
  };
  let routineId = id;
  if (existing) {
    // Si cambia el código, se actualiza en las rutinas que lo incluían.
    if (existing.code !== code) for (const r of siblings.filter((x) => (x.includes ?? []).includes(existing.code))) ctx.db.update<Routine>('routines', r.id, { includes: r.includes.map((c) => (c === existing.code ? code : c)) });
    ctx.db.update<Routine>('routines', existing.id, data);
  } else {
    routineId = ctx.p.uuid();
    ctx.db.insert<Routine>('routines', { id: routineId, planId, ...data });
    // Vehículos con el plan: la rutina nueva arranca hoy con su kilometraje actual (línea base estimada, se puede corregir).
    for (const v of vehiclesWith(ctx, planId))
      ctx.db.insert<PmSchedule>('pm_schedules', {
        id: ctx.p.uuid(), vehicleId: v.id, routineId, lastDoneAt: ctx.p.now().toISOString(), lastDoneMeter: v.currentOdometer ?? 0, baselineEstimated: true,
        nextDueMeter: null, nextDueDate: null, projectedDueDate: null, pctConsumed: 0, status: 'ok', openWorkOrderId: null, computedAt: null,
      });
  }
  audit(ctx, existing ? 'update' : 'create', 'routine', routineId, data);
  return { id: routineId, vehicles: vehiclesWith(ctx, planId).length, generated: recomputePlan(ctx, planId) };
}

export function deleteRoutine(ctx: Ctx, id: string) {
  need(ctx, 'pm_plan.manage');
  const r = ctx.db.get<Routine>('routines', id);
  if (!r) throw new AppError('NOT_FOUND', 'Rutina no encontrada', 404);
  const siblings = ctx.db.all<Routine>('routines').filter((x) => x.planId === r.planId && x.id !== id);
  if (!siblings.length) throw new AppError('VALIDATION_ERROR', 'El plan debe tener al menos una rutina');
  for (const s of siblings.filter((x) => (x.includes ?? []).includes(r.code))) ctx.db.update<Routine>('routines', s.id, { includes: s.includes.filter((c) => c !== r.code) });
  for (const s of ctx.db.all<PmSchedule>('pm_schedules').filter((x) => x.routineId === id)) ctx.db.remove('pm_schedules', s.id);
  // Se conserva la rutina si tiene OT en el historial (para no perder la referencia); solo se desliga del plan.
  if (ctx.db.all<WorkOrder>('work_orders').some((o) => o.pmRoutineId === id)) ctx.db.update<Routine>('routines', id, { planId: `retirada:${r.planId}` });
  else ctx.db.remove('routines', id);
  audit(ctx, 'delete', 'routine', id, { code: r.code, planId: r.planId });
  return { deleted: r.code, generated: recomputePlan(ctx, r.planId) };
}

/** Asigna (o quita) el plan a varios vehículos a la vez. Los que ya lo tienen no se tocan. */
export function assignPlanBulk(ctx: Ctx, planId: string | null, vehicleIds: string[]) {
  need(ctx, 'pm_plan.manage');
  const generated: string[] = [];
  let changed = 0;
  for (const vid of [...new Set(vehicleIds)]) {
    const v = ctx.db.get<Vehicle>('vehicles', vid);
    if (!v || v.maintenancePlanId === planId) continue;
    generated.push(...assignPlan(ctx, vid, planId).generated);
    changed++;
  }
  return { changed, generated };
}
