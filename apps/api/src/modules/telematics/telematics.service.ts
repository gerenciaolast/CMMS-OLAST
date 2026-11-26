import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { Prisma } from '@prisma/client';
import { normalizePlate } from '@cmms/domain';
import { PrismaService } from '../../common/prisma.service';
import { AppError } from '../../common/errors';
import type { AuthUser } from '../../common/auth.decorators';
import { VehiclesService } from '../vehicles/vehicles.service';
import { NotificationsService } from '../notifications/notifications.service';
import { parseIturanReport, IturanReportError } from './ituran-report';

/** Usuario de sistema a cuyo nombre quedan las lecturas GPS. Inactivo: no puede iniciar sesión. */
export const ITURAN_SYSTEM_EMAIL = 'integracion.ituran@sistema.local';

export interface IturanImportSummary {
  account: string | null;
  vehicles: number;
  updated: { plate: string; from: number | null; to: number }[];
  unchanged: string[];
  flagged: { plate: string; km: number; reason: string }[];
  rejected: { plate: string; km: number; current: number | null; reason: string }[];
  unknownPlates: { plate: string; km: number; group: string | null }[];
  retired: string[];
  pmGenerated: string[];
}

@Injectable()
export class TelematicsService {
  private readonly logger = new Logger('Ituran');

  constructor(
    private readonly prisma: PrismaService,
    private readonly vehicles: VehiclesService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Usuario de sistema «Integración Ituran» (se crea la primera vez, inactivo). */
  private async systemUser(organizationId: string): Promise<AuthUser> {
    let u = await this.prisma.user.findFirst({ where: { organizationId, email: ITURAN_SYSTEM_EMAIL } });
    if (!u) {
      const role = await this.prisma.role.findUniqueOrThrow({ where: { organizationId_code: { organizationId, code: 'technician' } } });
      u = await this.prisma.user.create({
        data: { organizationId, roleId: role.id, email: ITURAN_SYSTEM_EMAIL, fullName: 'Integración Ituran (GPS)', active: false, passwordHash: await hash(randomBytes(32).toString('hex')) },
      });
    }
    return { id: u.id, organizationId, email: u.email, role: 'system', permissions: ['vehicle.view', 'meter.record'], isGlobal: true, siteIds: null };
  }

  /** ¿Ya se procesó este correo? */
  async alreadyProcessed(messageId: string) {
    return !!(await this.prisma.telematicsImport.findUnique({ where: { messageId } }));
  }

  /**
   * Procesa un reporte de Ituran: registra el kilometraje de cada vehículo como lectura GPS con las reglas de siempre
   * (no se acepta un kilometraje menor; un salto mayor al uso diario máximo queda «a validar» y no mueve el vigente)
   * y, con cada lectura aceptada, recalcula el preventivo (alarmas y OT automáticas).
   */
  async importReport(organizationId: string, file: Buffer, meta: { source: 'ituran_email' | 'ituran_upload'; receivedAt: Date; filename?: string | null; messageId?: string | null; userId?: string | null }) {
    if (meta.messageId && (await this.alreadyProcessed(meta.messageId))) return { duplicate: true as const };
    let report;
    try {
      report = parseIturanReport(file);
    } catch (e) {
      const message = e instanceof IturanReportError ? e.message : 'No fue posible leer el reporte';
      await this.prisma.telematicsImport.create({
        data: { organizationId, source: meta.source, messageId: meta.messageId ?? null, receivedAt: meta.receivedAt, filename: meta.filename ?? null, status: 'failed', summary: { error: message }, createdById: meta.userId ?? null },
      });
      await this.notifications.notify({ organizationId, kind: 'telematics_failed', title: 'No se pudo leer el reporte de Ituran', body: `${message}. Archivo: ${meta.filename ?? '—'}. El kilometraje de hoy no se actualizó.`, link: '/vehiculos/importar', permission: 'vehicle.change_status' }).catch(() => 0);
      throw new AppError('ITURAN_REPORT_INVALID', message, 422);
    }

    const user = await this.systemUser(organizationId);
    const fleet = await this.prisma.vehicle.findMany({ where: { organizationId }, select: { id: true, plate: true, status: true, currentOdometer: true } });
    const byPlate = new Map(fleet.map((v) => [normalizePlate(v.plate), v]));
    const s: IturanImportSummary = { account: report.account, vehicles: report.rows.length, updated: [], unchanged: [], flagged: [], rejected: [], unknownPlates: [], retired: [], pmGenerated: [] };

    for (const row of report.rows) {
      const v = byPlate.get(row.plate);
      if (!v) { s.unknownPlates.push({ plate: row.plate, km: row.odometer, group: row.group }); continue; }
      if (v.status === 'retired') { s.retired.push(v.plate); continue; }
      if (v.currentOdometer === row.odometer) { s.unchanged.push(v.plate); continue; }
      try {
        const r = await this.vehicles.recordReading(user, v.id, { value: row.odometer, meterType: 'odometer', readAt: meta.receivedAt, source: 'gps' });
        if (r.status === 'flagged') s.flagged.push({ plate: v.plate, km: row.odometer, reason: r.flagReason ?? 'Salto de kilometraje fuera de lo normal' });
        else s.updated.push({ plate: v.plate, from: v.currentOdometer, to: row.odometer });
        s.pmGenerated.push(...r.pmGenerated);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        s.rejected.push({ plate: v.plate, km: row.odometer, current: v.currentOdometer, reason: e.message });
      }
    }

    const imp = await this.prisma.telematicsImport.create({
      data: { organizationId, source: meta.source, messageId: meta.messageId ?? null, receivedAt: meta.receivedAt, filename: meta.filename ?? null, status: 'processed', summary: s as unknown as Prisma.InputJsonValue, createdById: meta.userId ?? null },
    });
    this.logger.log(`Reporte Ituran: ${s.updated.length} actualizados, ${s.flagged.length} a validar, ${s.rejected.length} rechazados, ${s.unknownPlates.length} placas desconocidas`);

    const issues = [
      s.flagged.length ? `${s.flagged.length} a validar (${s.flagged.map((x) => x.plate).join(', ')})` : '',
      s.rejected.length ? `${s.rejected.length} rechazados por ser menores al vigente (${s.rejected.map((x) => x.plate).join(', ')})` : '',
      s.unknownPlates.length ? `placas que no están en la flota: ${s.unknownPlates.map((x) => x.plate).join(', ')}` : '',
    ].filter(Boolean);
    if (issues.length)
      await this.notifications.notify({
        organizationId, kind: 'telematics_review', title: 'Kilometraje Ituran: lecturas por revisar',
        body: `Reporte del ${meta.receivedAt.toISOString().slice(0, 10)}: ${s.updated.length} vehículos actualizados; ${issues.join('; ')}.`,
        link: '/vehiculos/importar', permission: 'vehicle.change_status', dedupeKey: `ituran-review:${imp.id}`,
      }).catch(() => 0);
    return { duplicate: false as const, id: imp.id, ...s };
  }

  async history(organizationId: string, take = 30) {
    return this.prisma.telematicsImport.findMany({ where: { organizationId }, orderBy: { receivedAt: 'desc' }, take });
  }

  /** Último reporte procesado con éxito (para saber si hoy ya llegó). */
  async lastProcessed(organizationId: string) {
    return this.prisma.telematicsImport.findFirst({ where: { organizationId, status: 'processed' }, orderBy: { receivedAt: 'desc' } });
  }
}
