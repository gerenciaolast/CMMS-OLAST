import { describe, expect, it } from 'vitest';
import { SheetsDb } from '../src/server/db';
import { authenticate, changePassword, hashPassword, login, saveUser } from '../src/server/auth';
import { systemUser } from '../src/server/context';
import type { User } from '../src/server/schema';
import { FakeCache, FakeSpreadsheet, TestPlatform, newDb } from './helpers';

describe('base de datos en Google Sheets', () => {
  it('crea la pestaña con encabezados, guarda como texto y convierte tipos al leer', () => {
    const ss = new FakeSpreadsheet();
    const db = new SheetsDb(ss);
    db.insert('vehicles', { id: 'v1', plate: 'ABC123', currentOdometer: 120500, attributes: { tires: { frontQty: 2 } }, year: 2020, createdAt: '2026-11-28T10:00:00.000Z' });
    db.insert('drivers', { id: 'd1', fullName: 'PEPE', documentId: '000123', active: true });
    const sh = ss.getSheetByName('vehicles')!;
    expect(sh.cells[0]![1]).toBe('plate');
    expect(sh.frozen).toBe(1);
    expect(sh.cells[1]![16]).toBe('120500'); // currentOdometer guardado como texto
    expect(sh.formats[1]![0]).toBe('@');

    const fresh = new SheetsDb(ss); // otra solicitud: lee de la hoja
    const v = fresh.get<{ currentOdometer: number; attributes: { tires: { frontQty: number } }; vin: string | null; year: number }>('vehicles', 'v1')!;
    expect(v.currentOdometer).toBe(120500);
    expect(v.year).toBe(2020);
    expect(v.attributes.tires.frontQty).toBe(2);
    expect(v.vin).toBeNull();
    expect(fresh.get<{ documentId: string; active: boolean }>('drivers', 'd1')).toMatchObject({ documentId: '000123', active: true }); // la cédula conserva los ceros

    fresh.update('vehicles', 'v1', { currentOdometer: 121000 });
    expect(new SheetsDb(ss).get<{ currentOdometer: number }>('vehicles', 'v1')!.currentOdometer).toBe(121000);
    fresh.remove('vehicles', 'v1');
    expect(new SheetsDb(ss).all('vehicles')).toHaveLength(0);
  });

  it('reemplazar una tabla completa (instalación)', () => {
    const ss = new FakeSpreadsheet();
    const db = new SheetsDb(ss);
    db.replaceAll('sites', [{ id: 's1', code: 'BOG', name: 'Bogotá', active: true }, { id: 's2', code: 'CAL', name: 'Cali', active: true }]);
    expect(new SheetsDb(ss).all('sites')).toHaveLength(2);
  });
});

describe('ingreso con usuario y clave', () => {
  const setup = () => {
    const p = new TestPlatform();
    const db = newDb();
    db.insert<User>('users', { id: 'u1', username: 'jperez', fullName: 'JUAN PEREZ', email: null, role: 'driver', siteIds: ['s1'], ...hashPassword(p, '1234'), mustChangePassword: true, active: true, failedLogins: 0, lockedUntil: null, lastLoginAt: null, createdAt: '' });
    return { p, db };
  };

  it('ingresa con clave sencilla y la sesión identifica al usuario con su rol y sede', () => {
    const { p, db } = setup();
    const r = login(db, p, ' JPerez ', '1234');
    expect(r.mustChangePassword).toBe(true);
    const u = authenticate(db, p, r.token);
    expect(u).toMatchObject({ username: 'jperez', role: 'driver', siteIds: ['s1'] });
    expect(u.permissions).toContain('inspection.perform');
    expect(db.all<{ passwordHash: string }>('users')[0]!.passwordHash).not.toContain('1234');
  });

  it('bloquea 15 minutos tras 5 claves erradas', () => {
    const { p, db } = setup();
    for (let i = 0; i < 5; i++) expect(() => login(db, p, 'jperez', 'mala')).toThrow('Usuario o clave incorrectos');
    expect(() => login(db, p, 'jperez', '1234')).toThrow(/bloqueado/);
    p.advance(16 * 60_000);
    expect(login(db, p, 'jperez', '1234').token).toBeTruthy();
  });

  it('la sesión vence a los 7 días y el cambio de clave valida la actual', () => {
    const { p, db } = setup();
    const r = login(db, p, 'jperez', '1234');
    const ctx = { db, p, user: authenticate(db, p, r.token) };
    expect(() => changePassword(ctx, 'x', '5678')).toThrow('La clave actual no es correcta');
    expect(() => changePassword(ctx, '1234', '12')).toThrow(/al menos 4/);
    changePassword(ctx, '1234', '5678');
    expect(db.get<User>('users', 'u1')!.mustChangePassword).toBe(false);
    p.advance(8 * 86_400_000);
    expect(() => authenticate(db, p, r.token)).toThrow('Su sesión terminó');
  });

  it('el administrador crea usuarios; los roles por sede exigen sede', () => {
    const { p, db } = setup();
    const ctx = { db, p, user: systemUser() };
    expect(() => saveUser(ctx, null, { username: 'tec 1', fullName: 'Técnico Uno', role: 'technician', siteIds: ['s1'], password: '1111' })).toThrow(/sin espacios/);
    expect(() => saveUser(ctx, null, { username: 'tec1', fullName: 'Técnico Uno', role: 'technician', password: '1111' })).toThrow(/sede/);
    const { id } = saveUser(ctx, null, { username: 'tec1', fullName: 'Técnico Uno', role: 'technician', siteIds: ['s1'], password: '1111' });
    expect(db.get<User>('users', id)).toMatchObject({ fullName: 'TÉCNICO UNO', mustChangePassword: true });
    expect(() => saveUser(ctx, null, { username: 'tec1', fullName: 'Otro', role: 'technician', siteIds: ['s1'], password: '2222' })).toThrow(/Ya existe/);
  });

  it('memoria compartida: la segunda solicitud no abre la hoja y una escritura se ve en las demás', () => {
    const ss = new FakeSpreadsheet();
    const cache = new FakeCache();
    let opened = 0;
    const open = () => { opened++; return ss; };
    const a = new SheetsDb(open, cache);
    a.insert('sites', { id: 's1', code: 'BOG', name: 'Bogotá', city: 'Bogotá', active: true });
    expect(new SheetsDb(open, cache).all('sites')).toHaveLength(1); // lee la hoja y la guarda en memoria
    opened = 0;
    const b = new SheetsDb(open, cache);
    expect(b.get<{ name: string }>('sites', 's1')!.name).toBe('Bogotá');
    expect(opened).toBe(0); // servido desde la memoria
    b.update('sites', 's1', { name: 'Bogotá D.C.' }); // otra solicitud escribe
    expect(new SheetsDb(open, cache).get<{ name: string }>('sites', 's1')!.name).toBe('Bogotá D.C.');
    // Tablas grandes: se parten en trozos de menos de 100 KB.
    const big = new SheetsDb(open, cache);
    for (let i = 0; i < 400; i++) big.insert('audit', { id: `a${i}`, at: 'x', userId: 'u', action: 'update', entity: 'vehicle', entityId: 'v', detail: { texto: 'x'.repeat(400) } });
    expect(new SheetsDb(open, cache).all('audit')).toHaveLength(400);
    opened = 0;
    expect(new SheetsDb(open, cache).all('audit')).toHaveLength(400);
    expect(opened).toBe(0);
    // Edición manual de la hoja + «Recargar datos».
    ss.getSheetByName('sites')!.getRange(2, 3, 1, 1).setValues([['BOGOTÁ (A MANO)']]);
    const c = new SheetsDb(open, cache);
    expect(c.get<{ name: string }>('sites', 's1')!.name).toBe('Bogotá D.C.');
    c.forget();
    expect(new SheetsDb(open, cache).get<{ name: string }>('sites', 's1')!.name).toBe('BOGOTÁ (A MANO)');
  });
});
