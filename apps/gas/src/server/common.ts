import { DEFAULT_ROLES, type Permission, type RoleCode, type VehicleStatus } from '@cmms/shared';
import { formatDocumentNumber } from '@cmms/domain';
import type { Ctx } from './context';
import type { Notification, StatusLog, User, Vehicle } from './schema';

/** Numeración consecutiva sin huecos por serie y año (AV-2026-000001, OT-2026-000001). La llamada va dentro del bloqueo de la solicitud. */
export function nextNumber(ctx: Ctx, series: 'AV' | 'OT', at = ctx.p.now()): string {
  const year = Number(ctx.p.localDay(at).slice(0, 4));
  const key = `${series}-${year}`;
  const cur = ctx.db.get<{ key: string; value: number }>('counters', key);
  const n = (cur?.value ?? 0) + 1;
  if (cur) ctx.db.update('counters', key, { value: n });
  else ctx.db.insert('counters', { key, value: n });
  return formatDocumentNumber(series, year, n);
}

/** Cambia el estado del vehículo cerrando el intervalo vigente del historial (base de la disponibilidad). */
export function setVehicleStatus(ctx: Ctx, vehicleId: string, status: VehicleStatus, reason: string | null, source: string, workOrderId: string | null = null) {
  const now = ctx.p.now().toISOString();
  const open = ctx.db.all<StatusLog>('status_log').filter((l) => l.vehicleId === vehicleId && !l.endedAt);
  for (const l of open) ctx.db.update<StatusLog>('status_log', l.id, { endedAt: now });
  ctx.db.insert<StatusLog>('status_log', { id: ctx.p.uuid(), vehicleId, status, reason, startedAt: now, endedAt: null, workOrderId, userId: ctx.user.id === 'system' ? null : ctx.user.id, source });
  ctx.db.update<Vehicle>('vehicles', vehicleId, { status, statusReason: reason, updatedAt: now });
}

/**
 * Notificación en la app + correo a los usuarios con el permiso (y de la sede, si aplica).
 * dedupeKey evita repetir el mismo aviso (por usuario).
 */
export function notify(ctx: Ctx, n: { kind: string; title: string; body: string; link?: string | null; permission: Permission; siteId?: string | null; dedupeKey?: string }) {
  const users = ctx.db.all<User>('users').filter((u) => {
    const def = DEFAULT_ROLES[u.role as RoleCode];
    if (!u.active || !def?.permissions.includes(n.permission)) return false;
    return !n.siteId || def.global || (u.siteIds ?? []).includes(n.siteId);
  });
  const existing = n.dedupeKey ? new Set(ctx.db.all<Notification>('notifications').map((x) => x.dedupeKey)) : new Set<string | null>();
  const now = ctx.p.now().toISOString();
  let sent = 0;
  for (const u of users) {
    const key = n.dedupeKey ? `${n.dedupeKey}:${u.id}` : null;
    if (key && existing.has(key)) continue;
    const error = u.email ? ctx.p.sendMail([u.email], `[CMMS OLAST] ${n.title}`, `${n.body}\n\nIngrese al CMMS para ver el detalle.`) : 'Usuario sin correo: visible solo en la app';
    if (!error) sent++;
    ctx.db.insert<Notification>('notifications', { id: ctx.p.uuid(), userId: u.id, kind: n.kind, title: n.title, body: n.body, link: n.link ?? null, sentAt: error ? null : now, error, dedupeKey: key, createdAt: now });
  }
  // Destinatarios adicionales (correos que no son usuarios del CMMS, p. ej. el buzón de logística): Configuración.
  const extra = String(ctx.db.get<{ key: string; value: string }>('settings', 'alerts.extraRecipients')?.value ?? '').split(/[,;\s]+/).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  const key = n.dedupeKey ? `${n.dedupeKey}:extra` : null;
  if (extra.length && !(key && existing.has(key))) {
    const error = ctx.p.sendMail(extra, `[CMMS OLAST] ${n.title}`, `${n.body}\n\nMensaje automático del CMMS de flota de OLAST.`);
    if (!error) sent++;
    ctx.db.insert<Notification>('notifications', { id: ctx.p.uuid(), userId: '', kind: n.kind, title: n.title, body: n.body, link: n.link ?? null, sentAt: error ? null : now, error, dedupeKey: key, createdAt: now });
  }
  return sent;
}

export const round = (n: number) => Math.round(n);
export const iso = (d: Date) => d.toISOString();
