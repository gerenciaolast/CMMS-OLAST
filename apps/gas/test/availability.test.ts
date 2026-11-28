import { beforeEach, describe, expect, it } from 'vitest';
import { cellDay, dispatch, type ApiDeps } from '../src/server/api';
import { ensureAdmin, ensureTables, seedCatalogs } from '../src/server/setup';
import { workdays } from '../src/server/availability';
import type { Site, Vehicle } from '../src/server/schema';
import { TestPlatform, newDb } from './helpers';

let p: TestPlatform;
let deps: ApiDeps;
const call = <T = any>(token: string | null, method: string, args: Record<string, unknown> = {}): T => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = dispatch(deps, token, method, args);
  if (!r.ok) throw Object.assign(new Error(r.error.message), { code: r.error.code });
  return r.data as T;
};
const at = (day: string) => new Date(`${day}T00:00:00-05:00`).toISOString(); // medianoche en Bogotá

/** Cuadro de ejemplo (formato del archivo de OLAST): octubre 2026, ABC123 con 2 días FDS correctivo y 1 preventivo. */
function cuadro() {
  const days = ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-05', '2026-10-06'];
  return [{
    name: 'OCTUBRE', values: [
      ['CÁLCULO DE DISPONIBILIDAD', '', '', 26],
      ['SUCURSAL', 'PLACA', 'MANTENIMIENTO', ...days.map((d) => new Date(`${d}T05:00:00Z`))],
      ['BOGOTA', 'ABC 123', 'PREVENTIVO', '', '', '', 'FDS', ''],
      ['', '', 'CORRECTIVO', 'FDS', 'FDS', '', '', ''],
      ['BOGOTA', 'ZZZ999', 'PREVENTIVO', '', '', '', '', ''],
      ['', '', 'CORRECTIVO', '', '', '', '', ''],
    ],
  }, { name: 'RESUMEN', values: [['Promedio', 0.97]] }];
}

describe('Registro de disponibilidad (días hábiles, política 2026)', () => {
  let admin: string, jefe: string;
  beforeEach(() => {
    p = new TestPlatform(); // 28-nov-2026 10:00 Bogotá
    const db = newDb();
    deps = { db, p, readBook: () => cuadro() };
    ensureTables(db);
    seedCatalogs(db, p);
    const cred = ensureAdmin(db, p)!;
    admin = call(null, 'login', { username: cred.username, password: cred.password }).token;
    const bog = db.all<Site>('sites').find((x) => x.code === 'BOG')!;
    call(admin, 'users.save', { username: 'jefe', fullName: 'jefe', role: 'maintenance_manager', siteIds: [bog.id], password: '1111' });
    jefe = call(null, 'login', { username: 'jefe', password: '1111' }).token;
    db.insert('vehicle_models', { id: 'm1', make: 'CHEVROLET', model: 'NHR', typeCode: 'CAR' });
    const now = p.now().toISOString();
    db.insert<Vehicle>('vehicles', {
      id: 'v1', plate: 'ABC123', siteId: bog.id, modelId: 'm1', status: 'operational', statusReason: null, year: 2020, vin: null, engineNumber: null, color: null, serviceType: null,
      ownership: 'own', titleHolder: null, loadCapacityKg: null, criticality: 'B', criticalityScore: null, currentOdometer: 1000, lastReadingAt: now, maintenancePlanId: null,
      attributes: {}, notes: null, retiredAt: null, createdAt: now, updatedAt: now,
    });
    db.insert('work_orders', { id: 'pm1', number: 'OT-2026-000001', vehicleId: 'v1', siteId: bog.id, type: 'PM', priority: 'P3', status: 'closed', origin: 'pm', description: 'PM', failures: [], tasks: [], laborCost: 0, partsCost: 0, externalCost: 0, totalCost: 0, createdAt: now });
    const log = (id: string, status: string, from: string, to: string | null, workOrderId: string | null = null) =>
      db.insert('status_log', { id, vehicleId: 'v1', status, reason: 'x', startedAt: at(from), endedAt: to ? at(to) : null, workOrderId, userId: null, source: 'auto' });
    log('a', 'operational', '2026-10-01', '2026-11-03');
    log('b', 'out_of_service_maintenance', '2026-11-03', '2026-11-06'); // mar, mié, jue: correctiva
    log('c', 'operational', '2026-11-06', '2026-11-10');
    log('d', 'out_of_service_maintenance', '2026-11-10', '2026-11-11', 'pm1'); // martes: preventiva
    log('e', 'out_of_service_accident', '2026-11-11', '2026-11-12'); // siniestro: se muestra, no resta
    log('f', 'operational', '2026-11-12', null);
  });

  it('cuenta lunes a sábado sin domingos ni festivos de Colombia', () => {
    // Noviembre 2026: 25 días de lunes a sábado; festivos lunes 2 (Todos los Santos) y lunes 16 (Independencia de Cartagena).
    expect(workdays('2026-11')).toHaveLength(23);
    expect(workdays('2026-11')).not.toContain('2026-11-02');
    expect(workdays('2026-11')).not.toContain('2026-11-16');
    expect(workdays('2026-11')).toContain('2026-11-28'); // sábado
  });

  it('2026: descuenta las paradas correctivas, no las preventivas', () => {
    const r = call(jefe, 'availability.month', { month: '2026-11' });
    expect(r.days).toHaveLength(22); // hasta hoy, sábado 28
    const v = r.vehicles[0];
    expect(['2026-11-03', '2026-11-04', '2026-11-05'].map((d) => v.marks[d].mark)).toEqual(['C', 'C', 'C']);
    expect(v.marks['2026-11-10'].mark).toBe('P');
    expect(v.marks['2026-11-11'].mark).toBe('S');
    expect(v.marks['2026-11-06'].mark).toBe('D');
    expect(r.policy.includePreventive).toBe(false);
    expect(r.fleet.availability).toBeCloseTo(19 / 22);
    expect(r.fleet.withPreventive).toBeCloseTo(18 / 22);
  });

  it('la política para el próximo año no cambia el registro de 2026', () => {
    expect(() => call(jefe, 'availability.policy', { fromYear: 2027 })).toThrow(/permiso/);
    expect(() => call(admin, 'availability.policy', { fromYear: 2026 })).toThrow(/2027/);
    call(admin, 'availability.policy', { fromYear: 2027 });
    expect(call(jefe, 'availability.month', { month: '2026-11' }).fleet.availability).toBeCloseTo(19 / 22);
    p.clock = new Date('2027-01-20T15:00:00Z');
    jefe = call(null, 'login', { username: 'jefe', password: '1111' }).token; // la sesión de 7 días venció
    expect(call(jefe, 'availability.month', { month: '2027-01' }).policy.includePreventive).toBe(true);
  });

  it('la corrección manual del jefe manda sobre el cálculo y queda con motivo', () => {
    expect(() => call(jefe, 'availability.mark', { vehicleId: 'v1', day: '2026-11-08', mark: 'C', note: 'x' })).toThrow(/días hábiles/); // domingo
    expect(() => call(jefe, 'availability.mark', { vehicleId: 'v1', day: '2026-11-07', mark: 'C' })).toThrow(/motivo/);
    call(jefe, 'availability.mark', { vehicleId: 'v1', day: '2026-11-05', mark: 'D', note: 'Salió del taller en la mañana' });
    call(jefe, 'availability.mark', { vehicleId: 'v1', day: '2026-11-07', mark: 'C', note: 'Varado en ruta' });
    const r = call(jefe, 'availability.month', { month: '2026-11' });
    expect(r.vehicles[0].marks['2026-11-05']).toMatchObject({ mark: 'D', corrected: true });
    expect(r.fleet.correctiveDays).toBe(3);
    call(jefe, 'availability.mark', { vehicleId: 'v1', day: '2026-11-05', mark: null });
    expect(call(jefe, 'availability.month', { month: '2026-11' }).vehicles[0].marks['2026-11-05'].mark).toBe('C');
  });

  it('importa el cuadro de Excel al registro (FDS correctivo/preventivo) sin pisar correcciones', () => {
    call(jefe, 'availability.mark', { vehicleId: 'v1', day: '2026-10-06', mark: 'C', note: 'Corrección' });
    const r = call(jefe, 'availability.import', { filename: 'Disponibilidad 2026.xlsx', base64: '' });
    expect(r.vehicles).toBe(1);
    expect(r.warnings.join(' ')).toMatch(/ZZZ999/);
    expect(r.warnings.join(' ')).toMatch(/RESUMEN/);
    const oct = call(jefe, 'availability.month', { month: '2026-10' }).vehicles[0];
    expect(['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-05', '2026-10-06'].map((d) => oct.marks[d].mark)).toEqual(['C', 'C', 'D', 'P', 'C']);
    call(jefe, 'availability.import', { filename: 'Disponibilidad 2026.xlsx', base64: '' }); // repetible
    expect(deps.db.all('availability_marks')).toHaveLength(5);
    const trend = call(jefe, 'availability.year', { year: 2026 });
    expect(trend.map((m: { month: string }) => m.month)).toContain('2026-11');
  });

  it('lee fechas de encabezado de Sheets, texto o número de serie de Excel', () => {
    expect(cellDay(p, new Date('2026-10-05T05:00:00Z'))).toBe('2026-10-05');
    expect(cellDay(p, 46300)).toBe('2026-10-05');
    expect(cellDay(p, '2026-10-05')).toBe('2026-10-05');
    expect(cellDay(p, 'PLACA')).toBeNull();
  });
});
