import { DEFAULT_ROLES, type Permission, type RoleCode } from '@cmms/shared';
import type { Db } from './db';
import { AppError, type Platform } from './platform';
import type { Site, Vehicle } from './schema';

/** Usuario autenticado de la solicitud. siteIds null = todas las sedes (rol global). */
export interface AuthUser {
  id: string;
  username: string;
  fullName: string;
  role: RoleCode | 'system';
  permissions: Permission[];
  siteIds: string[] | null;
}

export interface Ctx {
  db: Db;
  p: Platform;
  user: AuthUser;
}

export const ROLE_NAME = (role: string) => (DEFAULT_ROLES as Record<string, { name: string }>)[role]?.name ?? role;

export function need(ctx: Ctx, perm: Permission) {
  if (!ctx.user.permissions.includes(perm)) throw new AppError('FORBIDDEN', 'No tiene permiso para esta acción', 403);
}

/** ¿El vehículo está en las sedes visibles del usuario? */
export function inScope(user: AuthUser, v: Pick<Vehicle, 'siteId'>) {
  return user.siteIds === null || user.siteIds.includes(v.siteId);
}

export function scopedVehicle(ctx: Ctx, id: string): Vehicle {
  const v = ctx.db.get<Vehicle>('vehicles', id);
  if (!v || !inScope(ctx.user, v)) throw new AppError('NOT_FOUND', 'Vehículo no encontrado', 404);
  return v;
}

export function siteName(ctx: Ctx, id: string) {
  return ctx.db.get<Site>('sites', id)?.name ?? '—';
}

/** Registro de auditoría de las acciones que cambian datos. */
export function audit(ctx: Ctx, action: string, entity: string, entityId: string | null, detail: unknown = {}) {
  ctx.db.insert('audit', { id: ctx.p.uuid(), at: ctx.p.now().toISOString(), userId: ctx.user.id, action, entity, entityId, detail });
}

/** Sistema: para tareas programadas (lectura de Ituran, recálculo del preventivo). */
export function systemUser(): AuthUser {
  return { id: 'system', username: 'sistema', fullName: 'Sistema CMMS', role: 'system', permissions: [...new Set(Object.values(DEFAULT_ROLES).flatMap((r) => r.permissions))], siteIds: null };
}
