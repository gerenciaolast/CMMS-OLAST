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

describe('Flota cambiante: ingresos, traslados de sede, bajas y reingresos', () => {
  let admin: string, jefe: string, bog: Site, cal: Site;
  beforeEach(() => {
    p = new TestPlatform(); // 28-nov-2026
    const db = newDb();
    deps = { db, p };
    ensureTables(db);
    seedCatalogs(db, p);
    const cred = ensureAdmin(db, p)!;
    admin = call(null, 'login', { username: cred.username, password: cred.password }).token;
    bog = db.all<Site>('sites').find((x) => x.code === 'BOG')!;
    cal = db.all<Site>('sites').find((x) => x.code === 'CAL')!;
    call(admin, 'users.save', { username: 'jefe', fullName: 'jefe', role: 'maintenance_manager', siteIds: [bog.id], password: '1111', email: 'jefe@example.com' });
    jefe = call(null, 'login', { username: 'jefe', password: '1111' }).token;
  });

  const ingresar = (extra: Record<string, unknown> = {}) => call(jefe, 'vehicles.create', {
    plate: 'gvt 541', siteId: bog.id, make: 'Foton', model: 'Aumark', typeCode: 'CAR', year: 2025, ownership: 'own', titleHolder: 'Olast SAS', currentOdometer: 6677, startedAt: '2026-11-02', ...extra,
  });

  it('ingresa un vehículo con su sede, kilometraje e historial', () => {
    const r = ingresar();
    expect(r.plate).toBe('GVT541');
    const d = call(jefe, 'vehicles.get', { id: r.id });
    expect(d.vehicle).toMatchObject({ siteId: bog.id, currentOdometer: 6677, titleHolder: 'OLAST SAS', status: 'operational' });
    expect(d.model).toMatchObject({ make: 'FOTON', model: 'AUMARK', typeCode: 'CAR' });
    expect(d.sites).toHaveLength(1);
    expect(() => ingresar()).toThrow(/ya está en la flota/);
    call(jefe, 'vehicles.update', { id: r.id, ownership: 'rental', attributes: { maintenanceBy: 'Bancolombia (renting)' } });
    expect(call(jefe, 'vehicles.get', { id: r.id }).vehicle).toMatchObject({ ownership: 'rental', attributes: { maintenanceBy: 'Bancolombia (renting)' } });
  });

  it('el traslado de sede queda en el historial y la disponibilidad cuenta cada día en su sede', () => {
    const { id } = ingresar();
    expect(() => call(jefe, 'vehicles.transfer', { id, siteId: cal.id, date: '2026-11-17' })).toThrow(/motivo/);
    call(jefe, 'vehicles.transfer', { id, siteId: cal.id, date: '2026-11-17', reason: 'Refuerzo operación Cali' });
    const d = call(admin, 'vehicles.get', { id });
    expect(d.vehicle.siteId).toBe(cal.id);
    expect(d.sites.map((x: { site: string; endedAt: string | null }) => [x.site, !!x.endedAt])).toEqual([['Cali', false], ['Bogotá', true]]);
    // Noviembre: hábiles del 3 al 28 (sin festivos 2 y 16). Bogotá: 3–14 (11 días); Cali: 17–28 (11 días).
    const enBog = call(admin, 'availability.month', { month: '2026-11', site: bog.id });
    const enCal = call(admin, 'availability.month', { month: '2026-11', site: cal.id });
    expect(enBog.fleet.requiredDays).toBe(11);
    expect(enCal.fleet.requiredDays).toBe(11);
    expect(enBog.vehicles[0].marks['2026-11-17']).toBeUndefined();
    // El supervisor de Bogotá ya no ve el vehículo, pero sí sus días en Bogotá.
    call(admin, 'users.save', { username: 'taller', fullName: 'taller', role: 'workshop_supervisor', siteIds: [bog.id], password: '3333' });
    const taller = call(null, 'login', { username: 'taller', password: '3333' }).token;
    expect(() => call(taller, 'vehicles.get', { id })).toThrow();
    expect(call(taller, 'availability.month', { month: '2026-11' }).fleet.requiredDays).toBe(11);
  });

  it('baja y reingreso (en otra sede)', () => {
    const { id } = ingresar();
    call(jefe, 'vehicles.status', { id, status: 'retired', reason: 'Fin de contrato' });
    expect(call(jefe, 'vehicles.list', {})).toHaveLength(0);
    expect(() => ingresar()).toThrow(/Reingresar/);
    expect(() => call(jefe, 'vehicles.reactivate', { id })).toThrow(/motivo/);
    call(admin, 'vehicles.reactivate', { id, reason: 'Nuevo contrato', siteId: cal.id, currentOdometer: 7000 });
    const d = call(admin, 'vehicles.get', { id });
    expect(d.vehicle).toMatchObject({ status: 'operational', siteId: cal.id, currentOdometer: 7000, retiredAt: null });
  });

  it('descarta una lectura errada de Ituran sin mover el kilometraje', () => {
    const { id } = ingresar({ currentOdometer: 54_788 });
    const r = call(jefe, 'vehicles.reading', { id, value: 106_043 });
    expect(r.status).toBe('flagged');
    expect(() => call(jefe, 'vehicles.rejectReading', { id, readingId: r.reading.id })).toThrow(/por qué/);
    call(jefe, 'vehicles.rejectReading', { id, readingId: r.reading.id, reason: 'Error del reporte, corregido por Ituran' });
    p.advance(5 * 86_400_000);
    jefe = call(null, 'login', { username: 'jefe', password: '1111' }).token;
    call(jefe, 'vehicles.reading', { id, value: 58_601 });
    const d = call(jefe, 'vehicles.get', { id });
    expect(d.vehicle.currentOdometer).toBe(58_601);
    expect(d.readings.some((x: { value: number }) => x.value === 106_043)).toBe(false);
  });

  it('configuración: remitente de Ituran y destinatarios adicionales de las alarmas', () => {
    expect(call(admin, 'settings.get').ituranFrom).toBe('reporter@worldfleet.com');
    expect(() => call(admin, 'settings.save', { extraRecipients: 'malo@', ituranFrom: '' })).toThrow(/inválido/);
    expect(() => call(jefe, 'settings.get')).toThrow(/permiso/);
    call(admin, 'settings.save', { extraRecipients: 'logistica@example.com; otro@example.com', ituranFrom: '' });
    const { id } = ingresar();
    call(jefe, 'requests.create', { vehicleId: id, description: 'Pérdida de frenos', canOperate: 'no' });
    const to = p.mails.map((m) => m.to.join(','));
    expect(to).toContain('logistica@example.com,otro@example.com');
    expect(to).toContain('jefe@example.com');
  });

  it('reasigna la sede desde la edición y queda en el historial', () => {
    const { id } = ingresar();
    call(jefe, 'vehicles.update', { id, siteId: cal.id, color: 'Blanco' });
    const d = call(jefe, 'vehicles.get', { id });
    expect(d.vehicle).toMatchObject({ siteId: cal.id, color: 'BLANCO' });
    expect(d.sites[0]).toMatchObject({ site: 'Cali', reason: 'Reasignación de sede (edición del vehículo)' });
    expect(call(jefe, 'vehicles.list', { site: cal.id })).toHaveLength(1);
    expect(call(jefe, 'vehicles.list', { site: bog.id })).toHaveLength(0);
  });
});
