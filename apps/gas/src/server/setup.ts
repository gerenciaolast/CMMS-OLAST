import { DEFAULT_ROLES } from '@cmms/shared';
import { BASE_CHECKLIST, DOCUMENT_TYPES, FAILURE_CAUSES, FAILURE_MODES, PRIORITIES, REPAIR_ACTIONS, SITES, VEHICLE_TYPES } from '../../../api/prisma/seed/catalogs';
import { PM_PLANS } from '../../../api/prisma/seed/pm-plans';
import type { Db, Row } from './db';
import { hashPassword } from './auth';
import type { Platform } from './platform';
import { TABLES, type Table } from './schema';

/**
 * Instalación: crea todas las pestañas, carga los catálogos (si están vacíos) y, opcionalmente,
 * importa los datos del CMMS anterior desde el archivo de migración (JSON exportado de PostgreSQL).
 */
export function ensureTables(db: Db) {
  for (const t of Object.keys(TABLES) as Table[]) db.all(t);
}

export function seedCatalogs(db: Db, p: Platform) {
  const empty = (t: Table) => db.all(t).length === 0;
  const now = p.now().toISOString();
  if (empty('sites')) db.replaceAll('sites', SITES.map(([code, name]) => ({ id: p.uuid(), code, name, city: name, active: true })));
  if (empty('vehicle_types')) db.replaceAll('vehicle_types', VEHICLE_TYPES.map((t) => ({ code: t.code, name: t.name, maxDailyUsage: t.maxDailyUsage })));
  if (empty('document_types')) db.replaceAll('document_types', DOCUMENT_TYPES.map((t) => ({ code: t.code, name: t.name, isBlocking: t.isBlocking, alertDays: t.alertDays ?? [30, 15, 7] })));
  if (empty('priorities')) db.replaceAll('priorities', PRIORITIES.map((x) => ({ code: x.code, name: x.name, responseHours: x.targetResponseHours, resolutionHours: x.targetResolutionHours })));
  if (empty('failure_modes')) db.replaceAll('failure_modes', FAILURE_MODES.map(([code, name]) => ({ code, name })));
  if (empty('failure_causes')) db.replaceAll('failure_causes', FAILURE_CAUSES.map(([code, name]) => ({ code, name })));
  if (empty('repair_actions')) db.replaceAll('repair_actions', REPAIR_ACTIONS.map(([code, name]) => ({ code, name })));
  if (empty('checklist_items'))
    db.replaceAll('checklist_items', BASE_CHECKLIST.map(([text, componentCode, isCritical, requiresPhotoOnFail, excludedTypes], i) => ({
      id: p.uuid(), sequence: (i + 1) * 10, text, componentCode, isCritical, requiresPhotoOnFail, onlyTypes: null, excludedTypes: excludedTypes ?? null,
    })));
  if (empty('plans')) {
    const plans: Row[] = [];
    const routines: Row[] = [];
    for (const def of PM_PLANS) {
      const planId = p.uuid();
      plans.push({ id: planId, code: def.code, name: def.name, description: def.description });
      def.routines.forEach((r, i) => routines.push({
        id: p.uuid(), planId, code: r.code, name: r.name, sequence: i + 1, intervalDistance: r.km ?? null, intervalDays: r.days ?? null, includes: r.includes,
        tasks: r.tasks.map((t) => t[0]), estimatedHours: Math.round((1 + r.tasks.length * 0.3 + r.includes.length) * 10) / 10,
      }));
    }
    db.replaceAll('plans', plans);
    db.replaceAll('routines', routines);
  }
  if (empty('settings')) db.replaceAll('settings', [{ key: 'installedAt', value: now }, { key: 'availability.includePreventive', value: 'false' }]);
}

/** Crea el administrador inicial si no hay usuarios. Devuelve la clave temporal (para mostrarla una sola vez). */
export function ensureAdmin(db: Db, p: Platform) {
  if (db.all('users').length) return null;
  const password = simplePassword(p);
  db.insert('users', { id: p.uuid(), username: 'admin', fullName: 'ADMINISTRADOR', email: null, role: 'admin', siteIds: null, ...hashPassword(p, password), mustChangePassword: true, active: true, failedLogins: 0, lockedUntil: null, lastLoginAt: null, createdAt: p.now().toISOString() });
  return { username: 'admin', password };
}

/** Clave temporal sencilla de 6 dígitos (se pide cambiarla al primer ingreso). */
export function simplePassword(p: Platform) {
  return String(parseInt(p.randomToken().slice(0, 8), 16) % 900_000 + 100_000);
}

export interface MigrationFile { version: 1; exportedAt: string; tables: Partial<Record<Table, Row[]>> }

/**
 * Importa el archivo de migración: reemplaza cada tabla incluida. Los usuarios migrados reciben una clave temporal
 * (las claves del sistema anterior no se pueden convertir) y deben cambiarla al ingresar.
 */
export function importMigration(db: Db, p: Platform, data: MigrationFile) {
  if (data?.version !== 1 || !data.tables) throw new Error('El archivo no es una migración válida del CMMS (versión 1)');
  const counts: Record<string, number> = {};
  const credentials: { username: string; fullName: string; role: string; password: string }[] = [];
  for (const [t, rows] of Object.entries(data.tables) as [Table, Row[]][]) {
    if (!(t in TABLES) || !Array.isArray(rows)) continue;
    let out = rows;
    if (t === 'users')
      out = rows.map((u) => {
        const password = simplePassword(p);
        credentials.push({ username: String(u.username), fullName: String(u.fullName), role: (DEFAULT_ROLES as Record<string, { name: string }>)[String(u.role)]?.name ?? String(u.role), password });
        return { ...u, ...hashPassword(p, password), mustChangePassword: true, failedLogins: 0, lockedUntil: null };
      });
    db.replaceAll(t, out);
    counts[t] = out.length;
  }
  return { counts, credentials };
}
