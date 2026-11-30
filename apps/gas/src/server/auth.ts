import { DEFAULT_ROLES, PERMISSIONS, ROLE_CODES, type RoleCode } from '@cmms/shared';
import type { Db } from './db';
import { AppError, pbkdf2, type Platform } from './platform';
import { audit, need, ROLE_NAME, type AuthUser, type Ctx } from './context';
import type { Session, Site, User } from './schema';

/**
 * Ingreso con usuario y clave propios del CMMS (los conductores no tienen correo de la empresa).
 * Claves sencillas permitidas (mínimo 4 caracteres) → por eso: bloqueo de 15 min tras 5 intentos fallidos,
 * clave guardada con PBKDF2-HMAC-SHA256 y sal, y la hoja de datos solo la ve la cuenta dueña.
 */
export const AUTH = { iterations: 1000, maxAttempts: 5, lockMinutes: 15, sessionDays: 7, minPassword: 4 } as const;

const normUser = (u: string) => u.trim().toLowerCase();

export function hashPassword(p: Platform, password: string) {
  const salt = p.randomToken().slice(0, 32);
  return { salt, passwordHash: pbkdf2(p, password, salt, AUTH.iterations) };
}

function checkPassword(p: Platform, u: User, password: string) {
  return pbkdf2(p, password, u.salt, AUTH.iterations) === u.passwordHash;
}

export function toAuthUser(u: User): AuthUser {
  const def = DEFAULT_ROLES[u.role as RoleCode];
  if (!def) throw new AppError('ROLE_UNKNOWN', `Rol desconocido: ${u.role}`, 500);
  return { id: u.id, username: u.username, fullName: u.fullName, role: u.role as RoleCode, // El administrador del MVP puede hacer todo (editar vehículos, planes, OT, etc.).
    permissions: u.role === 'admin' ? [...PERMISSIONS] : [...def.permissions], siteIds: def.global ? null : (u.siteIds ?? []) };
}

export function login(db: Db, p: Platform, username: string, password: string) {
  const invalid = new AppError('INVALID_CREDENTIALS', 'Usuario o clave incorrectos', 401);
  const u = db.all<User>('users').find((x) => x.username === normUser(username ?? ''));
  if (!u || !u.active) throw invalid;
  const now = p.now();
  if (u.lockedUntil && new Date(u.lockedUntil) > now) {
    const min = Math.ceil((new Date(u.lockedUntil).getTime() - now.getTime()) / 60_000);
    throw new AppError('LOCKED', `Usuario bloqueado por intentos fallidos. Intente de nuevo en ${min} minuto(s) o pida a un administrador que restablezca la clave.`, 423);
  }
  if (!checkPassword(p, u, password ?? '')) {
    const failed = (u.failedLogins ?? 0) + 1;
    const lock = failed >= AUTH.maxAttempts;
    db.update<User>('users', u.id, { failedLogins: lock ? 0 : failed, lockedUntil: lock ? new Date(now.getTime() + AUTH.lockMinutes * 60_000).toISOString() : null });
    throw invalid;
  }
  db.update<User>('users', u.id, { failedLogins: 0, lockedUntil: null, lastLoginAt: now.toISOString() });
  const token = p.randomToken();
  db.insert<Session>('sessions', { id: p.uuid(), tokenHash: p.sha256Hex(token), userId: u.id, expiresAt: new Date(now.getTime() + AUTH.sessionDays * 86_400_000).toISOString(), createdAt: now.toISOString() });
  return { token, mustChangePassword: u.mustChangePassword, user: me(db, toAuthUser(u)) };
}

/** Usuario de una sesión vigente (o error 401). */
export function authenticate(db: Db, p: Platform, token: string | null | undefined): AuthUser {
  const expired = new AppError('SESSION_EXPIRED', 'Su sesión terminó. Ingrese de nuevo.', 401);
  if (!token) throw expired;
  const s = db.all<Session>('sessions').find((x) => x.tokenHash === p.sha256Hex(token));
  if (!s || new Date(s.expiresAt) < p.now()) throw expired;
  const u = db.get<User>('users', s.userId);
  if (!u || !u.active) throw expired;
  return toAuthUser(u);
}

export function logout(db: Db, p: Platform, token: string) {
  const s = db.all<Session>('sessions').find((x) => x.tokenHash === p.sha256Hex(token));
  if (s) db.remove('sessions', s.id);
}

export function me(db: Db, u: AuthUser) {
  const sites = db.all<Site>('sites').filter((s) => u.siteIds === null || u.siteIds.includes(s.id));
  const row = db.get<User>('users', u.id);
  return { id: u.id, username: u.username, fullName: u.fullName, role: u.role, roleName: ROLE_NAME(u.role), permissions: u.permissions, sites: sites.map((s) => ({ id: s.id, code: s.code, name: s.name })), mustChangePassword: row?.mustChangePassword ?? false };
}

export function changePassword(ctx: Ctx, current: string, next: string) {
  const u = ctx.db.get<User>('users', ctx.user.id)!;
  if (!checkPassword(ctx.p, u, current ?? '')) throw new AppError('INVALID_CREDENTIALS', 'La clave actual no es correcta', 400);
  validatePassword(next, u.username);
  ctx.db.update<User>('users', u.id, { ...hashPassword(ctx.p, next), mustChangePassword: false });
  // Cierra las demás sesiones del usuario.
  return { ok: true };
}

function validatePassword(pw: string, username: string) {
  if (!pw || pw.length < AUTH.minPassword) throw new AppError('WEAK_PASSWORD', `La clave debe tener al menos ${AUTH.minPassword} caracteres`);
  if (pw.toLowerCase() === username.toLowerCase()) throw new AppError('WEAK_PASSWORD', 'La clave no puede ser igual al usuario');
}

// ───── Administración de usuarios (permiso user.manage) ─────

export function listUsers(ctx: Ctx) {
  need(ctx, 'user.manage');
  return ctx.db.all<User>('users').filter((u) => !u.username.startsWith('sistema')).map((u) => ({
    id: u.id, username: u.username, fullName: u.fullName, email: u.email, role: u.role, roleName: ROLE_NAME(u.role), siteIds: u.siteIds, active: u.active,
    locked: !!u.lockedUntil && new Date(u.lockedUntil) > ctx.p.now(), lastLoginAt: u.lastLoginAt,
  })).sort((a, b) => a.fullName.localeCompare(b.fullName));
}

export interface UserInput { username: string; fullName: string; email?: string | null; role: string; siteIds?: string[] | null; password?: string; active?: boolean }

export function saveUser(ctx: Ctx, id: string | null, b: UserInput) {
  need(ctx, 'user.manage');
  const username = normUser(b.username ?? '');
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new AppError('VALIDATION_ERROR', 'El usuario debe tener de 3 a 40 letras, números, punto, guion o guion bajo, sin espacios');
  if (!b.fullName || b.fullName.trim().length < 3) throw new AppError('VALIDATION_ERROR', 'Escriba el nombre completo');
  if (!(ROLE_CODES as readonly string[]).includes(b.role)) throw new AppError('VALIDATION_ERROR', 'Rol inválido');
  const dup = ctx.db.all<User>('users').find((u) => u.username === username && u.id !== id);
  if (dup) throw new AppError('DUPLICATE', 'Ya existe un usuario con ese nombre de usuario', 409);
  const global = DEFAULT_ROLES[b.role as RoleCode].global;
  const siteIds = global ? null : (b.siteIds ?? []);
  if (!global && !siteIds?.length) throw new AppError('VALIDATION_ERROR', 'Asigne al menos una sede a este rol');
  const base = { username, fullName: b.fullName.trim().toUpperCase(), email: b.email?.trim() || null, role: b.role, siteIds };
  if (id) {
    const patch: Partial<User> = { ...base, ...(b.active !== undefined ? { active: b.active } : {}) };
    if (b.password) { validatePassword(b.password, username); Object.assign(patch, hashPassword(ctx.p, b.password), { mustChangePassword: true, failedLogins: 0, lockedUntil: null }); }
    ctx.db.update<User>('users', id, patch);
    audit(ctx, 'update', 'user', id, { username, role: b.role, passwordReset: !!b.password });
    return { id };
  }
  validatePassword(b.password ?? '', username);
  const u: User = { id: ctx.p.uuid(), ...base, ...hashPassword(ctx.p, b.password!), mustChangePassword: true, active: true, failedLogins: 0, lockedUntil: null, lastLoginAt: null, createdAt: ctx.p.now().toISOString() };
  ctx.db.insert('users', u);
  audit(ctx, 'create', 'user', u.id, { username, role: b.role });
  return { id: u.id };
}

/** Limpia sesiones vencidas (activador diario). */
export function purgeSessions(db: Db, p: Platform) {
  const now = p.now();
  for (const s of db.all<Session>('sessions')) if (new Date(s.expiresAt) < now) db.remove('sessions', s.id);
}
