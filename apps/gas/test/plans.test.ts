import { beforeEach, describe, expect, it } from 'vitest';
import { dispatch, type ApiDeps } from '../src/server/api';
import { ensureAdmin, ensureTables, seedCatalogs } from '../src/server/setup';
import type { Site } from '../src/server/schema';
import { TestPlatform, newDb } from './helpers';

let p: TestPlatform;
let deps: ApiDeps;
const call = <T = any>(token: string | null, method: string, args: Record<string, unknown> = {}): T => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = dispatch(deps, token, method, args);
  if (!r.ok) throw Object.assign(new Error(r.error.message), { code: r.error.code });
  return r.data as T;
};

describe('Administrador: vehículos y planes de mantenimiento editables; filtro de sede', () => {
  let admin: string, bog: Site, cal: Site, v1: string, v2: string;
  beforeEach(() => {
    p = new TestPlatform();
    const db = newDb();
    deps = { db, p };
    ensureTables(db);
    seedCatalogs(db, p);
    const cred = ensureAdmin(db, p)!;
    admin = call(null, 'login', { username: cred.username, password: cred.password }).token;
    bog = db.all<Site>('sites').find((x) => x.code === 'BOG')!;
    cal = db.all<Site>('sites').find((x) => x.code === 'CAL')!;
    const base = { make: 'Chevrolet', model: 'NHR', typeCode: 'CAR', year: 2020, startedAt: '2026-10-01' };
    v1 = call(admin, 'vehicles.create', { ...base, plate: 'AAA111', siteId: bog.id, currentOdometer: 10_000 }).id;
    v2 = call(admin, 'vehicles.create', { ...base, plate: 'BBB222', siteId: cal.id, currentOdometer: 20_000 }).id;
  });

  it('el administrador edita la ficha (incluida la placa) y asigna planes', () => {
    call(admin, 'vehicles.update', { id: v1, plate: 'aaa-112', vin: '9GDNLR77xxx', titleHolder: 'Olast' });
    expect(call(admin, 'vehicles.get', { id: v1 }).vehicle).toMatchObject({ plate: 'AAA112', vin: '9GDNLR77XXX', titleHolder: 'OLAST' });
    expect(() => call(admin, 'vehicles.update', { id: v1, plate: 'BBB222' })).toThrow(/ya existe/);
    const plan = call<{ id: string; code: string }[]>(admin, 'plans.list').find((x) => x.code === 'CAM-6K')!;
    const r = call(admin, 'plans.assign', { planId: plan.id, vehicleIds: [v1, v2] });
    expect(r.changed).toBe(2);
    expect(call(admin, 'pm.vehicle', { id: v1 }).schedules.length).toBeGreaterThan(0);
  });

  it('crea un plan, le agrega rutinas, las ajusta y recalcula los vehículos', () => {
    const { id: planId } = call(admin, 'plans.save', { code: 'cam-8k', name: 'Camión 8.000 km' });
    expect(() => call(admin, 'routines.save', { planId, code: 'A', name: 'Servicio A', tasks: 'Cambio de aceite' })).toThrow(/intervalo/);
    expect(() => call(admin, 'routines.save', { planId, code: 'A', name: 'Servicio A', intervalDistance: 8000, tasks: '' })).toThrow(/tarea/);
    call(admin, 'routines.save', { planId, code: 'A', name: 'Servicio A', intervalDistance: 8000, intervalDays: 180, tasks: 'Cambio de aceite\nFiltro de aceite' });
    call(admin, 'plans.assign', { planId, vehicleIds: [v1] });
    // Rutina nueva en un plan que ya tiene vehículos: el vehículo empieza a llevarla.
    const b = call(admin, 'routines.save', { planId, code: 'B', name: 'Servicio B', intervalDistance: 16000, includes: ['A'], tasks: ['Filtro de aire'] });
    expect(b.vehicles).toBe(1);
    expect(call(admin, 'pm.vehicle', { id: v1 }).schedules.map((s: { routine: { code: string } }) => s.routine.code)).toEqual(['A', 'B']);
    expect(() => call(admin, 'routines.save', { planId, code: 'C', name: 'Servicio C', intervalDistance: 9000, includes: ['X'], tasks: 'x' })).toThrow(/inválidas/);
    // Se acorta el intervalo de A: el vehículo (que ya rodó 2.000 km desde la línea base) queda por ejecutar y se genera la OT.
    p.advance(5 * 86_400_000); // 400 km por día (la sesión dura 7 días)
    call(admin, 'vehicles.reading', { id: v1, value: 12_000 });
    const a = call<{ id: string; routines: { id: string; code: string }[] }[]>(admin, 'plans.list').find((x) => x.id === planId)!.routines.find((r) => r.code === 'A')!;
    const res = call(admin, 'routines.save', { id: a.id, name: 'Servicio A', intervalDistance: 2000, tasks: 'Cambio de aceite' });
    expect(res.generated).toHaveLength(1);
    // Quitar una rutina la desliga de los vehículos y de las que la incluían.
    call(admin, 'routines.delete', { id: a.id });
    const plan = call<{ id: string; routines: { code: string; includes: string[] }[] }[]>(admin, 'plans.list').find((x) => x.id === planId)!;
    expect(plan.routines.map((r) => r.code)).toEqual(['B']);
    expect(plan.routines[0]!.includes).toEqual([]);
    expect(() => call(admin, 'plans.delete', { id: planId })).toThrow(/asignado/);
    const copy = call(admin, 'plans.copy', { id: planId, code: 'CAM-8K-B', name: 'Copia' });
    expect(call<{ id: string; routines: unknown[] }[]>(admin, 'plans.list').find((x) => x.id === copy.id)!.routines).toHaveLength(1);
    call(admin, 'plans.delete', { id: copy.id });
  });

  it('el filtro de sede aplica en flota, preventivo, OT, avisos, cumplimiento y disponibilidad', () => {
    call(admin, 'orders.create', { vehicleId: v1, type: 'CP', priority: 'P3', description: 'Frenos' });
    call(admin, 'orders.create', { vehicleId: v2, type: 'CP', priority: 'P3', description: 'Luces' });
    call(admin, 'requests.create', { vehicleId: v2, description: 'Ruido en motor', canOperate: 'yes' });
    expect(call(admin, 'vehicles.list', { site: cal.id }).map((v: { plate: string }) => v.plate)).toEqual(['BBB222']);
    expect(call(admin, 'orders.list', { status: 'open', site: bog.id }).map((o: { plate: string }) => o.plate)).toEqual(['AAA111']);
    expect(call(admin, 'requests.list', { site: bog.id })).toHaveLength(0);
    expect(call(admin, 'requests.list', { site: cal.id })).toHaveLength(1);
    expect(call(admin, 'inspections.daily', { site: cal.id }).vehicles).toHaveLength(1);
    expect(call(admin, 'availability.month', { month: '2026-11', site: cal.id }).vehicles).toHaveLength(1);
    expect(call(admin, 'home', { site: cal.id }).pendingRequests).toBe(1);
  });

  it('editar marca, línea o tipo de un vehículo no cambia a los demás', () => {
    call(admin, 'vehicles.update', { id: v1, make: 'Foton', model: 'Aumark', typeCode: 'CAR' });
    call(admin, 'vehicles.update', { id: v2, make: 'Foton', model: 'Aumark', typeCode: 'CPE' });
    expect(call(admin, 'vehicles.get', { id: v1 }).model).toMatchObject({ make: 'FOTON', model: 'AUMARK', typeCode: 'CAR' });
    expect(call(admin, 'vehicles.get', { id: v2 }).model).toMatchObject({ make: 'FOTON', model: 'AUMARK', typeCode: 'CPE' });
    // Corrección de kilometraje por el administrador
    call(admin, 'vehicles.update', { id: v1, currentOdometer: 10_500 });
    expect(call(admin, 'vehicles.get', { id: v1 }).vehicle.currentOdometer).toBe(10_500);
  });

  it('porcentajes de alarma, generación de OT y tolerancia por rutina', () => {
    const { id: planId } = call(admin, 'plans.save', { code: 'PRUEBA', name: 'Plan de prueba' });
    expect(() => call(admin, 'routines.save', { planId, code: 'A', name: 'Servicio A', intervalDistance: 10_000, tasks: 'Aceite', upcomingPct: 95, generatePct: 90 })).toThrow(/menor/);
    call(admin, 'routines.save', { planId, code: 'A', name: 'Servicio A', intervalDistance: 10_000, tasks: 'Aceite', upcomingPct: 50, generatePct: 70, tolerancePct: 5 });
    call(admin, 'plans.assign', { planId, vehicleIds: [v1] });
    p.advance(5 * 86_400_000);
    call(admin, 'vehicles.reading', { id: v1, value: 15_500 }); // 55 %: alarma «próximo»
    expect(call(admin, 'pm.vehicle', { id: v1 }).schedules[0].status).toBe('upcoming');
    p.advance(1 * 86_400_000);
    const r = call(admin, 'vehicles.reading', { id: v1, value: 16_800 }); // 68 %: todavía sin OT
    expect(r.pmGenerated).toHaveLength(0);
    p.advance(1 * 86_400_000);
    expect(call(admin, 'vehicles.reading', { id: v1, value: 17_100 }).pmGenerated).toHaveLength(1); // 71 %: se genera la OT
  });
});
