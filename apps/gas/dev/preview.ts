/**
 * Vista previa local de la web app SIN Google: sirve dist/Index.html con un reemplazo de google.script.run
 * que llama al mismo servidor (api.ts) sobre una base en memoria con datos de DEMOSTRACIÓN (placas ficticias).
 * Uso: pnpm --filter @cmms/gas preview  →  http://localhost:8787  (usuario admin / clave 1234).
 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dispatch, type ApiDeps } from '../src/server/api';
import { ensureAdmin, ensureTables, importMigration, seedCatalogs } from '../src/server/setup';
import { hashPassword } from '../src/server/auth';
import type { Plan, Routine, Site, User, Vehicle } from '../src/server/schema';
import { TestPlatform, newDb } from '../test/helpers';

class LivePlatform extends TestPlatform { override now() { return new Date(); } }

const p = new LivePlatform();
const db = newDb();
ensureTables(db);
// Con CMMS_DATA=<ruta de cmms-migracion.json> se prueba con datos reales (archivo local, nunca en el repositorio).
const DATA = process.env.CMMS_DATA;
if (DATA) importMigration(db, p, JSON.parse(readFileSync(DATA, 'utf8')));
seedCatalogs(db, p);
ensureAdmin(db, p);
for (const u of db.all<User>('users')) if (u.username === 'admin' || DATA) db.update<User>('users', u.id, { ...hashPassword(p, '1234'), mustChangePassword: false });
const deps: ApiDeps = { db, p, readGrid: () => [['Placas', 'Kilometraje'], ['', 'Actual'], ['DEM001', 61_000]], findReports: () => [] };
const call = (token: string | null, m: string, a: Record<string, unknown> = {}) => { const r = dispatch(deps, token, m, a); if (!r.ok) throw new Error(r.error.message); return r.data as never; };

// Datos de demostración
function demo() {
const token = (call(null, 'login', { username: 'admin', password: '1234' }) as { token: string }).token;
const bog = db.all<Site>('sites').find((s) => s.code === 'BOG') ?? db.all<Site>('sites')[0]!;
for (const [username, role, pw] of [['jefe', 'maintenance_manager', '1111'], ['conductor', 'driver', '2222'], ['taller', 'workshop_supervisor', '3333']] as const)
  call(token, 'users.save', { username, fullName: `Demo ${username}`, role, siteIds: [bog.id], password: pw });
for (const u of db.all<User>('users')) db.update<User>('users', u.id, { mustChangePassword: false });
const jefe = (call(null, 'login', { username: 'jefe', password: '1111' }) as { token: string }).token;
db.insert('vehicle_models', { id: 'm1', make: 'CHEVROLET', model: 'NHR', typeCode: 'CAR' });
const now = new Date().toISOString();
const plan = db.all<Plan>('plans').find((x) => x.code === 'CAM-6K') ?? db.all<Plan>('plans')[0]!;
[['DEM001', 60_000], ['DEM002', 125_400], ['DEM003', 8_200]].forEach(([plate, km], i) => {
  const id = `v${i + 1}`;
  db.insert<Vehicle>('vehicles', {
    id, plate: plate as string, siteId: bog.id, modelId: 'm1', status: 'operational', statusReason: null, year: 2021 + i, vin: null, engineNumber: null, color: 'BLANCO', serviceType: 'PARTICULAR',
    ownership: 'own', titleHolder: 'DEMO SAS', loadCapacityKg: 2000, criticality: i === 0 ? 'A' : null, criticalityScore: null, currentOdometer: km as number, lastReadingAt: now, maintenancePlanId: null,
    attributes: {}, notes: null, retiredAt: null, createdAt: now, updatedAt: now,
  });
  db.insert('readings', { id: `r${i}`, vehicleId: id, value: km, readAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), source: 'manual', isFlagged: false, flagReason: null, userId: null, createdAt: now });
  // Historial de demostración para el cuadro de disponibilidad: paradas correctivas y preventivas en los últimos 75 días.
  const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
  const stops: [number, number, string][] = i === 0 ? [[50, 46, 'C'], [20, 19, 'P']] : i === 1 ? [[33, 25, 'C'], [9, 6, 'C']] : [[14, 13, 'P']];
  let from = 75;
  stops.forEach(([s, e, k], j) => {
    db.insert('status_log', { id: `sl${i}-${j}a`, vehicleId: id, status: 'operational', reason: 'Inicial', startedAt: ago(from), endedAt: ago(s), workOrderId: null, userId: null, source: 'import' });
    db.insert('status_log', { id: `sl${i}-${j}b`, vehicleId: id, status: 'out_of_service_maintenance', reason: k === 'P' ? 'Cuadro de disponibilidad: parada preventiva' : 'Cuadro de disponibilidad: parada correctiva', startedAt: ago(s), endedAt: ago(e), workOrderId: null, userId: null, source: 'import' });
    from = e;
  });
  db.insert('status_log', { id: `sl${i}`, vehicleId: id, status: 'operational', reason: 'Inicial', startedAt: ago(from), endedAt: null, workOrderId: null, userId: null, source: 'import' });
  call(jefe, 'pm.assignPlan', { id, planId: plan.id });
});
const a = db.all<Routine>('routines').find((r) => r.planId === plan.id && r.sequence === 1)!;
const s1 = db.all<{ id: string; vehicleId: string; routineId: string }>('pm_schedules').find((x) => x.vehicleId === 'v1' && x.routineId === a.id)!;
call(jefe, 'pm.baseline', { scheduleId: s1.id, lastDoneAt: new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 10), lastDoneMeter: 53_000 });
db.insert('drivers', { id: 'd1', fullName: 'DEMO CONDUCTOR', documentId: null, phone: '3000000000', licenseCategory: 'C2', licenseExpiry: null, siteId: bog.id, userId: db.all<User>('users').find((u) => u.username === 'conductor')!.id, active: true });
db.insert('vehicle_drivers', { id: 'vd1', vehicleId: 'v1', driverId: 'd1', isPrimary: true });

}
if (!DATA) demo();

const here = (f: string) => fileURLToPath(new URL(f, `file://${process.cwd()}/dev/`)); // se ejecuta desde apps/gas
const shim = `<script>
window.google = { script: {
  run: (function make(ok, ko) { return new Proxy({}, { get: function (_, name) {
    if (name === 'withSuccessHandler') return function (f) { return make(f, ko); };
    if (name === 'withFailureHandler') return function (f) { return make(ok, f); };
    return function () { var args = Array.prototype.slice.call(arguments);
      fetch('/rpc/' + name, { method: 'POST', body: JSON.stringify(args) }).then(function (r) { return r.json(); }).then(function (d) { ok && ok(d); }, function (e) { ko && ko(e); }); };
  } }); })(),
  history: { push: function (s, p, h) { location.hash = h || ''; }, setChangeHandler: function () {} },
  url: { getLocation: function (cb) { cb({ hash: location.hash.replace(/^#/, '') }); } }
} };
</script>`;

createServer((req, res) => {
  if (req.method === 'POST' && req.url?.startsWith('/rpc/')) {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const [tok, method, args] = JSON.parse(body || '[]');
      const name = req.url!.slice(5);
      const out = name === 'api' ? dispatch(deps, tok, method, args ?? {}) : name === 'photo' ? p.imageDataUrl(method) : null;
      res.setHeader('content-type', 'application/json');
      // PREVIEW_DELAY_MS simula la demora de Google para probar cómo se siente la app.
      setTimeout(() => res.end(JSON.stringify(out)), Number(process.env.PREVIEW_DELAY_MS ?? 0));
    });
    return;
  }
  const html = readFileSync(here('../dist/Index.html'), 'utf8').replace('<head>', `<head><meta name="viewport" content="width=device-width, initial-scale=1">${shim}`);
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(html);
}).listen(Number(process.env.PORT ?? 8787), () => console.log(`Vista previa: http://localhost:${process.env.PORT ?? 8787}  ${DATA ? '(datos del archivo; todos los usuarios con clave 1234)' : '(admin/1234 · jefe/1111 · conductor/2222 · taller/3333)'}`));
