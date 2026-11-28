import { beforeEach, describe, expect, it } from 'vitest';
import { dispatch, type ApiDeps } from '../src/server/api';
import { ensureAdmin, ensureTables, importMigration, seedCatalogs } from '../src/server/setup';
import { ituranTick, type MailReport } from '../src/server/ituran';
import { systemUser } from '../src/server/context';
import type { Plan, Routine, Site, Vehicle, WorkOrder } from '../src/server/schema';
import { TestPlatform, newDb } from './helpers';

let p: TestPlatform;
let deps: ApiDeps;
let admin: string;
const call = <T = any>(token: string | null, method: string, args: Record<string, unknown> = {}): T => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = dispatch(deps, token, method, args);
  if (!r.ok) throw Object.assign(new Error(r.error.message), { code: r.error.code });
  return r.data as T;
};
const ituranGrid = (rows: [string, number][]) => [
  ['Administración de vehículos', '', '', 'CUENTA DEMO'], [], [],
  ['', '', '', '', '', 'Kilometraje', ''],
  ['Nombre', 'Placas', 'Grupo', 'Modelo', 'ID', 'Actual', 'Programado'],
  ...rows.map(([pl, km]) => [pl, pl, 'BOGOTA', '', '', km, '']),
];

/** Instala, crea usuarios y un camión con plan CAM-6K (último servicio A a 100.000 km hace 30 días). */
function install() {
  p = new TestPlatform();
  const db = newDb();
  deps = { db, p, readGrid: () => ituranGrid([['ABC123', 105_500]]) };
  ensureTables(db);
  seedCatalogs(db, p);
  const cred = ensureAdmin(db, p)!;
  admin = call(null, 'login', { username: cred.username, password: cred.password }).token;
  const bog = db.all<Site>('sites').find((x) => x.code === 'BOG')!;
  for (const [username, role, pw] of [['jefe', 'maintenance_manager', '1111'], ['conductor', 'driver', '2222'], ['supervisor', 'workshop_supervisor', '3333']] as const)
    call(admin, 'users.save', { username, fullName: username, role, siteIds: [bog.id], password: pw, email: `${username}@example.com` });
  db.insert('vehicle_models', { id: 'm1', make: 'CHEVROLET', model: 'NHR', typeCode: 'CAR' });
  const now = p.now().toISOString();
  db.insert<Vehicle>('vehicles', {
    id: 'v1', plate: 'ABC123', siteId: bog.id, modelId: 'm1', status: 'operational', statusReason: null, year: 2020, vin: null, engineNumber: null, color: null, serviceType: 'PUBLICO',
    ownership: 'own', titleHolder: null, loadCapacityKg: 2000, criticality: 'B', criticalityScore: null, currentOdometer: 104_000, lastReadingAt: now, maintenancePlanId: null,
    attributes: {}, notes: null, retiredAt: null, createdAt: now, updatedAt: now,
  });
  db.insert('readings', { id: 'r0', vehicleId: 'v1', value: 104_000, readAt: new Date(p.now().getTime() - 2 * 86_400_000).toISOString(), source: 'manual', isFlagged: false, flagReason: null, userId: null, createdAt: now });
  const driverUser = db.all<{ id: string; username: string }>('users').find((u) => u.username === 'conductor')!;
  db.insert('drivers', { id: 'd1', fullName: 'CONDUCTOR', documentId: null, phone: null, licenseCategory: 'C2', licenseExpiry: null, siteId: bog.id, userId: driverUser.id, active: true });
  db.insert('vehicle_drivers', { id: 'vd1', vehicleId: 'v1', driverId: 'd1', isPrimary: true });
  db.insert('status_log', { id: 'sl1', vehicleId: 'v1', status: 'operational', reason: 'Inicial', startedAt: now, endedAt: null, workOrderId: null, userId: null, source: 'import' });
  const plan = db.all<Plan>('plans').find((x) => x.code === 'CAM-6K')!;
  const jefe = call(null, 'login', { username: 'jefe', password: '1111' }).token;
  call(jefe, 'pm.assignPlan', { id: 'v1', planId: plan.id });
  const a = db.all<Routine>('routines').find((r) => r.planId === plan.id && r.code === 'A')!;
  const sched = db.all<{ id: string; routineId: string }>('pm_schedules').filter((x) => x.routineId === a.id)[0]!;
  call(jefe, 'pm.baseline', { scheduleId: sched.id, lastDoneAt: '2026-10-29', lastDoneMeter: 100_000 });
  return { db, jefe, driver: call(null, 'login', { username: 'conductor', password: '2222' }).token, supervisor: call(null, 'login', { username: 'supervisor', password: '3333' }).token };
}

describe('MVP en Google Apps Script', () => {
  let env: ReturnType<typeof install>;
  beforeEach(() => { env = install(); });

  it('instalación: catálogos, planes, checklist y administrador', () => {
    expect(env.db.all('sites')).toHaveLength(7);
    expect(env.db.all('plans')).toHaveLength(5);
    expect(env.db.all('checklist_items').length).toBeGreaterThanOrEqual(16);
    const me = call(admin, 'me');
    expect(me).toMatchObject({ username: 'admin', role: 'admin', mustChangePassword: true });
  });

  it('kilometraje → preventivo: genera la OT al 90 % y envía el correo de alarma', () => {
    const r = call(env.jefe, 'vehicles.reading', { id: 'v1', value: 105_500 }); // 5.500 de 6.000 km = 92 %
    expect(r.status).toBe('accepted');
    expect(r.pmGenerated).toHaveLength(1);
    const ot = env.db.all<WorkOrder>('work_orders')[0]!;
    expect(ot).toMatchObject({ type: 'PM', origin: 'pm', priority: 'P3', status: 'planned' });
    expect(ot.tasks.length).toBeGreaterThan(5);
    const mails = p.mails.filter((m) => m.subject.includes('ABC123'));
    expect(mails.flatMap((m) => m.to).sort()).toEqual(['jefe@example.com', 'supervisor@example.com']); // un correo a cada responsable de la sede
    expect(mails[0]!.subject).toContain('preventivo por ejecutar');
    // No duplica la OT si vuelve a registrar.
    call(env.jefe, 'vehicles.reading', { id: 'v1', value: 105_600 });
    expect(env.db.all<WorkOrder>('work_orders')).toHaveLength(1);
  });

  it('lecturas: rechaza menores y deja «a validar» un salto anormal sin mover el vigente', () => {
    expect(() => call(env.jefe, 'vehicles.reading', { id: 'v1', value: 103_000 })).toThrow('menor');
    const r = call(env.jefe, 'vehicles.reading', { id: 'v1', value: 130_000 });
    expect(r.status).toBe('flagged');
    expect(env.db.get<Vehicle>('vehicles', 'v1')!.currentOdometer).toBe(104_000);
    call(env.jefe, 'vehicles.validateReading', { id: 'v1', readingId: r.reading.id });
    expect(env.db.get<Vehicle>('vehicles', 'v1')!.currentOdometer).toBe(130_000);
  });

  it('Ituran por correo: procesa una vez, desde las 8:15, y avisa a las 12:00 si no llegó', () => {
    const report: MailReport = { messageId: 'm-1', receivedAt: p.now(), filename: 'Vehicles_Management.xls', grid: () => ituranGrid([['ABC123', 105_500], ['ZZZ999', 1000]]) };
    const ctx = { db: env.db, p, user: systemUser() };
    p.clock = new Date('2026-11-28T12:00:00Z'); // 7:00 Bogotá
    expect(ituranTick(ctx, () => [report])).toEqual({ skipped: 'antes de la hora de inicio' });
    p.clock = new Date('2026-11-28T13:20:00Z'); // 8:20
    report.receivedAt = p.now();
    const r = ituranTick(ctx, () => [report]) as { imported: string[] };
    expect(r.imported).toEqual(['m-1']);
    expect(env.db.get<Vehicle>('vehicles', 'v1')!.currentOdometer).toBe(105_500);
    expect(env.db.all<WorkOrder>('work_orders')).toHaveLength(1); // disparó el preventivo
    expect(p.mails.some((m) => m.subject.includes('lecturas por revisar'))).toBe(true); // placa desconocida
    expect(ituranTick(ctx, () => [report])).toEqual({ skipped: 'el reporte de hoy ya se procesó' });

    p.clock = new Date('2026-11-29T17:05:00Z'); // día siguiente 12:05 sin reporte
    ituranTick(ctx, () => []);
    expect(p.mails.filter((m) => m.subject.includes('No llegó el reporte de Ituran'))).toHaveLength(2); // jefe y supervisor
    ituranTick(ctx, () => []);
    expect(p.mails.filter((m) => m.subject.includes('No llegó el reporte de Ituran'))).toHaveLength(2); // una vez por día
  });

  it('subida manual del reporte de Ituran', () => {
    const r = call(env.jefe, 'ituran.upload', { filename: 'Vehicles_Management.xls', base64: 'x' });
    expect(r.updated).toEqual([{ plate: 'ABC123', from: 104_000, to: 105_500 }]);
  });

  it('inspección: el conductor ve su vehículo; defecto crítico → NO APTO, fuera de servicio, aviso y correo', () => {
    expect(call(env.driver, 'inspections.mine').map((v: { plate: string }) => v.plate)).toEqual(['ABC123']);
    const start = call(env.driver, 'inspections.start', { vehicleId: 'v1' });
    const frenos = start.items.find((i: { text: string }) => i.text.startsWith('Frenos'));
    const answers = start.items.map((i: { id: string }) => ({ itemId: i.id, answer: i.id === frenos.id ? 'defect' : 'ok', comment: i.id === frenos.id ? 'Pedal largo' : null }));
    const r = call(env.driver, 'inspections.submit', { vehicleId: 'v1', odometer: 104_050, signatureName: 'Conductor', answers });
    expect(r).toMatchObject({ result: 'unfit', resultLabel: 'NO APTO' });
    expect(r.createdRequests).toHaveLength(1);
    expect(env.db.get<Vehicle>('vehicles', 'v1')!.status).toBe('out_of_service_maintenance');
    expect(p.mails.some((m) => m.subject.includes('ABC123 NO APTO'))).toBe(true);
    // Repetido: se liga al aviso abierto.
    const r2 = call(env.driver, 'inspections.submit', { vehicleId: 'v1', odometer: 104_050, signatureName: 'Conductor', answers });
    expect(r2.linkedRequests).toEqual(r.createdRequests);
    expect(call(env.jefe, 'inspections.daily').done).toBe(0); // fuera de servicio: no se espera inspección
  });

  it('aviso → OT → ejecución → cierre: el vehículo vuelve a operar', () => {
    const av = call(env.driver, 'requests.create', { vehicleId: 'v1', description: 'Ruido en la caja al cambiar', canOperate: 'no', consequence: 'stops_operation' });
    expect(av.priority).toBe('P2'); // matriz: detiene la operación × criticidad B
    expect(env.db.get<Vehicle>('vehicles', 'v1')!.status).toBe('out_of_service_maintenance');
    const ok = call(env.jefe, 'requests.review', { id: av.id, action: 'approve' });
    const ot = ok.workOrderId;
    call(env.supervisor, 'orders.action', { id: ot, action: 'start', odometerIn: 104_100 });
    expect(() => call(env.supervisor, 'orders.action', { id: ot, action: 'complete' })).toThrow(/codificación completa/);
    call(env.supervisor, 'orders.action', { id: ot, action: 'complete', failures: [{ componentCode: 'TRA.CAJ.SIN', failureMode: 'DES', cause: 'DES', action: 'REE' }], partsCost: 350_000, externalCost: 120_000, supplier: 'Taller X' });
    const closed = call(env.supervisor, 'orders.action', { id: ot, action: 'close' });
    expect(closed.status).toBe('closed');
    expect(env.db.get<Vehicle>('vehicles', 'v1')!.status).toBe('operational');
    expect(env.db.get<WorkOrder>('work_orders', ot)!.totalCost).toBe(470_000);
    expect(() => call(env.driver, 'orders.list')).toThrow('No tiene permiso');
  });

  it('cerrar la OT preventiva reinicia la rutina', () => {
    call(env.jefe, 'vehicles.reading', { id: 'v1', value: 105_500 });
    const ot = env.db.all<WorkOrder>('work_orders')[0]!;
    for (const action of ['start', 'complete', 'close']) call(env.supervisor, 'orders.action', { id: ot.id, action, ...(action === 'complete' ? { tasks: ot.tasks.map((t) => ({ ...t, done: true })) } : {}) });
    const f = call(env.jefe, 'pm.forecast');
    const a = f.find((x: { routine: string }) => x.routine.startsWith('A'));
    expect(a).toMatchObject({ status: 'ok', nextDueMeter: 105_500 + 6_000 });
  });

  it('el conductor no ve vehículos de otros ni puede administrar', () => {
    expect(() => call(env.driver, 'users.list')).toThrow('No tiene permiso');
    expect(() => call('token-falso', 'me')).toThrow('Su sesión terminó');
  });

  it('migración: importa tablas y genera claves temporales para los usuarios', () => {
    const db = newDb();
    const r = importMigration(db, p, { version: 1, exportedAt: '', tables: { vehicles: [{ id: 'x', plate: 'XYZ999' }], users: [{ id: 'u', username: 'jefe.mantenimiento', fullName: 'JEFE', role: 'maintenance_manager', siteIds: null, active: true }] } });
    expect(r.counts).toEqual({ vehicles: 1, users: 1 });
    expect(r.credentials[0]!.password).toMatch(/^\d{6}$/);
    expect(dispatch({ db, p }, null, 'login', { username: 'jefe.mantenimiento', password: r.credentials[0]!.password }).ok).toBe(true);
  });
});
