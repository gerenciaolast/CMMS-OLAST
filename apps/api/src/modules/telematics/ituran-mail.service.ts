import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { PrismaService } from '../../common/prisma.service';
import { localDayRange } from '../../common/time';
import { NotificationsService } from '../notifications/notifications.service';
import { TelematicsService } from './telematics.service';

/**
 * Lectura automática del reporte diario de Ituran desde el correo (doc 06: odómetro GPS para las alarmas PM).
 *
 * Configuración (variables de entorno del servidor, nunca en el código):
 *   ITURAN_MAIL_USER       buzón, p. ej. gerencia@olast.co
 *   ITURAN_MAIL_PASSWORD   contraseña de aplicación de Google (NO la contraseña normal del correo)
 *   ITURAN_MAIL_HOST       imap.gmail.com (por defecto) · ITURAN_MAIL_PORT 993 · ITURAN_MAIL_FOLDER INBOX
 *   ITURAN_MAIL_FROM       opcional: solo correos de este remitente
 *   ITURAN_MAIL_ATTACHMENT opcional: patrón del nombre del adjunto (por defecto Vehicles_Management.xls)
 *   ITURAN_MAIL_START / ITURAN_MAIL_DEADLINE  hora local desde la que se busca (08:15) y hora límite para avisar (12:00)
 *
 * El buzón se abre en SOLO LECTURA: no marca correos como leídos, no los mueve ni los borra. Solo se procesan los
 * correos cuyo adjunto coincide con el reporte; los demás no se descargan.
 */
export interface MailCandidate { messageId: string; receivedAt: Date; from: string; subject: string; attachments: { filename: string; content: Buffer }[] }
export type MailboxReader = (since: Date) => Promise<MailCandidate[]>;

const CHECK_EVERY_MS = 15 * 60_000;

export function mailConfig(env = process.env) {
  return {
    user: env.ITURAN_MAIL_USER ?? '',
    password: env.ITURAN_MAIL_PASSWORD ?? '',
    host: env.ITURAN_MAIL_HOST || 'imap.gmail.com',
    port: Number(env.ITURAN_MAIL_PORT || 993),
    folder: env.ITURAN_MAIL_FOLDER || 'INBOX',
    from: env.ITURAN_MAIL_FROM || null,
    attachment: new RegExp(env.ITURAN_MAIL_ATTACHMENT || 'vehicles[_ ]?management.*\\.xlsx?$', 'i'),
    start: env.ITURAN_MAIL_START || '08:15',
    deadline: env.ITURAN_MAIL_DEADLINE || '12:00',
  };
}
type MailConfig = ReturnType<typeof mailConfig>;

/** Lector IMAP (Gmail): solo lectura, solo mensajes desde `since`, solo descarga los que traen un adjunto .xls/.xlsx. */
export function imapReader(cfg: MailConfig): MailboxReader {
  return async (since) => {
    const client = new ImapFlow({ host: cfg.host, port: cfg.port, secure: true, auth: { user: cfg.user, pass: cfg.password }, logger: false });
    await client.connect();
    const lock = await client.getMailboxLock(cfg.folder, { readOnly: true });
    try {
      const uids = (await client.search({ since, ...(cfg.from ? { from: cfg.from } : {}) }, { uid: true })) || [];
      const out: MailCandidate[] = [];
      for (const uid of uids.slice(-30)) {
        const meta = await client.fetchOne(String(uid), { bodyStructure: true, internalDate: true }, { uid: true });
        if (!meta || !JSON.stringify(meta.bodyStructure ?? {}).match(/\.xlsx?"/i)) continue; // sin adjunto Excel: ni se descarga
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!msg || !msg.source) continue;
        const p = await simpleParser(msg.source);
        out.push({
          messageId: p.messageId ?? `uid:${cfg.folder}:${uid}`,
          receivedAt: (meta.internalDate instanceof Date ? meta.internalDate : null) ?? p.date ?? new Date(),
          from: p.from?.text ?? '',
          subject: p.subject ?? '',
          attachments: p.attachments.map((a) => ({ filename: a.filename ?? '', content: a.content })),
        });
      }
      return out;
    } finally {
      lock.release();
      await client.logout().catch(() => undefined);
    }
  };
}

@Injectable()
export class IturanMailService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Ituran correo');
  private timer: NodeJS.Timeout | null = null;
  private cfg = mailConfig();
  /** Reemplazable en pruebas. */
  reader: MailboxReader = imapReader(this.cfg);
  lastCheckAt: Date | null = null;
  lastError: string | null = null;

  constructor(private readonly prisma: PrismaService, private readonly telematics: TelematicsService, private readonly notifications: NotificationsService) {}

  get configured() {
    return !!(this.cfg.user && this.cfg.password);
  }

  onModuleInit() {
    if (!this.configured || process.env.NODE_ENV === 'test') return;
    const run = () => void this.tick().catch((e) => this.logger.error(e instanceof Error ? e.message : String(e)));
    setTimeout(run, 30_000);
    this.timer = setInterval(run, CHECK_EVERY_MS);
    this.logger.log(`Lectura del reporte de Ituran activa: buzón ${this.maskedUser()}, desde las ${this.cfg.start}`);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  maskedUser() {
    const [u, d] = this.cfg.user.split('@');
    return u ? `${u.slice(0, 2)}…@${d ?? ''}` : '';
  }

  /** Revisión programada: después de la hora de inicio y solo si el reporte de hoy aún no se procesó. */
  async tick(now = new Date()) {
    const org = await this.prisma.organization.findFirstOrThrow();
    const today = localDayRange(org.timezone, now);
    const hhmm = now.toLocaleTimeString('en-GB', { timeZone: org.timezone, hour: '2-digit', minute: '2-digit' });
    if (hhmm < this.cfg.start) return { skipped: 'antes de la hora de inicio' };
    const last = await this.telematics.lastProcessed(org.id);
    if (last && last.receivedAt >= today.start) return { skipped: 'el reporte de hoy ya se procesó' };
    const r = await this.check(org.id, today.start);
    const after = await this.telematics.lastProcessed(org.id);
    if ((!after || after.receivedAt < today.start) && hhmm >= this.cfg.deadline)
      await this.notifications.notify({
        organizationId: org.id, kind: 'telematics_missing', title: 'No llegó el reporte de Ituran de hoy',
        body: `A las ${this.cfg.deadline} no se ha recibido el reporte de kilometraje de Ituran en ${this.maskedUser()}${this.lastError ? ` (error: ${this.lastError})` : ''}. Las alarmas de preventivo usan el último kilometraje conocido; si el reporte no llega, súbalo a mano en Flota → Plantilla Excel.`,
        link: '/vehiculos/importar', permission: 'vehicle.change_status', dedupeKey: `ituran-missing:${today.day}`,
      }).catch(() => 0);
    return r;
  }

  /** Busca reportes desde `since` (por defecto, ayer) y procesa los que no se hayan procesado. */
  async check(organizationId: string, since?: Date) {
    this.lastCheckAt = new Date();
    const from = since ?? new Date(Date.now() - 2 * 86_400_000);
    let candidates: MailCandidate[];
    try {
      candidates = await this.reader(from);
      this.lastError = null;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
      this.logger.warn(`No se pudo leer el buzón: ${this.lastError}`);
      return { checked: true, error: this.lastError, found: 0, imported: [] as string[] };
    }
    const reports = candidates
      .map((m) => ({ m, file: m.attachments.find((a) => this.cfg.attachment.test(a.filename)) }))
      .filter((x): x is { m: MailCandidate; file: { filename: string; content: Buffer } } => !!x.file)
      .sort((a, b) => a.m.receivedAt.getTime() - b.m.receivedAt.getTime());
    const imported: string[] = [];
    for (const { m, file } of reports) {
      if (await this.telematics.alreadyProcessed(m.messageId)) continue;
      try {
        await this.telematics.importReport(organizationId, file.content, { source: 'ituran_email', receivedAt: m.receivedAt, filename: file.filename, messageId: m.messageId });
        imported.push(m.messageId);
      } catch (e) {
        this.logger.warn(`Reporte ${file.filename} no procesado: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { checked: true, error: null, found: reports.length, imported };
  }

  status() {
    return { configured: this.configured, mailbox: this.configured ? this.maskedUser() : null, folder: this.cfg.folder, start: this.cfg.start, deadline: this.cfg.deadline, lastCheckAt: this.lastCheckAt, lastError: this.lastError };
  }
}
