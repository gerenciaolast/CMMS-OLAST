/// <reference types="google-apps-script" />
import type { Platform } from './platform';
import type { MailReport } from './ituran';

/**
 * Implementación de la plataforma con los servicios de Google Apps Script.
 * La configuración vive en las propiedades del script (no en el código): DB_ID, PHOTOS_FOLDER_ID, TEMP_FOLDER_ID.
 */
/** Servicio avanzado de Drive v3 (habilitado en appsscript.json). */
declare const Drive: { Files: { create(resource: object, blob?: GoogleAppsScript.Base.Blob): { id: string }; remove(id: string): void } };
declare const Gmail: { Users: { Messages: { list(user: string, opt: object): { messages?: { id: string }[] }; get(user: string, id: string, opt?: object): GmailMessage; Attachments: { get(user: string, messageId: string, id: string): { data: string } } } } };
interface GmailPart { filename?: string; mimeType?: string; body?: { attachmentId?: string; data?: string }; parts?: GmailPart[] }
interface GmailMessage { id: string; internalDate: string; payload: GmailPart & { headers?: { name: string; value: string }[] } }

export const props = () => PropertiesService.getScriptProperties();

export class GasPlatform implements Platform {
  timeZone = Session.getScriptTimeZone() || 'America/Bogota';
  now() { return new Date(); }
  uuid() { return Utilities.getUuid(); }
  randomToken() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); }
  sha256Hex(text: string) {
    return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8).map((b) => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');
  }
  hmacSha256(key: number[], message: number[]) {
    return Utilities.computeHmacSha256Signature(message, key) as number[];
  }
  localDay(d: Date) { return Utilities.formatDate(d, this.timeZone, 'yyyy-MM-dd'); }
  localTime(d: Date) { return Utilities.formatDate(d, this.timeZone, 'HH:mm'); }
  sendMail(to: string[], subject: string, body: string) {
    try {
      MailApp.sendEmail({ to: to.join(','), subject, body, name: 'CMMS OLAST' });
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }
  saveImage(name: string, mimeType: string, base64: string) {
    const folder = DriveApp.getFolderById(props().getProperty('PHOTOS_FOLDER_ID')!);
    const file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(base64), mimeType, name));
    return file.getId();
  }
  imageDataUrl(id: string) {
    try {
      const blob = DriveApp.getFileById(id).getBlob();
      return `data:${blob.getContentType()};base64,${Utilities.base64Encode(blob.getBytes())}`;
    } catch {
      return null;
    }
  }
}

/** Convierte un Excel (.xls/.xlsx) en una hoja temporal de Google para leer sus celdas, y la borra. */
export function readExcelGrid(blob: GoogleAppsScript.Base.Blob): unknown[][] {
  const tmp = Drive.Files.create({ name: `ituran-tmp-${Date.now()}`, mimeType: 'application/vnd.google-apps.spreadsheet', parents: [props().getProperty('TEMP_FOLDER_ID')!] }, blob);
  try {
    return SpreadsheetApp.openById(tmp.id).getSheets()[0]!.getDataRange().getValues();
  } finally {
    try { Drive.Files.remove(tmp.id); } catch { /* si falla, queda en la carpeta temporal */ }
  }
}

/** Todas las hojas de un Excel convertido a Google Sheets (el cuadro de disponibilidad trae una hoja por mes). */
export function readExcelBook(blob: GoogleAppsScript.Base.Blob): { name: string; values: unknown[][] }[] {
  const tmp = Drive.Files.create({ name: `cuadro-tmp-${Date.now()}`, mimeType: 'application/vnd.google-apps.spreadsheet', parents: [props().getProperty('TEMP_FOLDER_ID')!] }, blob);
  try {
    return SpreadsheetApp.openById(tmp.id).getSheets().map((sh) => ({ name: sh.getName().trim(), values: sh.getDataRange().getValues() }));
  } finally {
    try { Drive.Files.remove(tmp.id); } catch { /* queda en la carpeta temporal */ }
  }
}

const REPORT = /vehicles[_ ]?management.*\.xlsx?$/i;

function findPart(part: GmailPart): GmailPart | null {
  if (part.filename && REPORT.test(part.filename) && part.body?.attachmentId) return part;
  for (const p of part.parts ?? []) {
    const hit = findPart(p);
    if (hit) return hit;
  }
  return null;
}

/**
 * Busca en el Gmail de la cuenta dueña (API de Gmail, SOLO LECTURA) los correos con el reporte de Ituran
 * recibidos desde `since`. No marca, no mueve ni borra correos.
 */
export function gmailReportFinder(since: Date): MailReport[] {
  const days = Math.max(1, Math.ceil((Date.now() - since.getTime()) / 86_400_000));
  const sender = props().getProperty('ITURAN_FROM');
  const q = `has:attachment filename:vehicles_management newer_than:${days}d${sender ? ` from:${sender}` : ''}`;
  const list = Gmail.Users.Messages.list('me', { q, maxResults: 20 }).messages ?? [];
  const out: MailReport[] = [];
  for (const { id } of list) {
    const msg = Gmail.Users.Messages.get('me', id, { format: 'full' });
    const part = findPart(msg.payload);
    if (!part) continue;
    const messageId = msg.payload.headers?.find((h) => h.name.toLowerCase() === 'message-id')?.value ?? `gmail:${msg.id}`;
    out.push({
      messageId, receivedAt: new Date(Number(msg.internalDate)), filename: part.filename!,
      grid: () => {
        const data = Gmail.Users.Messages.Attachments.get('me', msg.id, part.body!.attachmentId!).data;
        return readExcelGrid(Utilities.newBlob(Utilities.base64DecodeWebSafe(data), part.mimeType ?? 'application/vnd.ms-excel', part.filename ?? 'Vehicles_Management.xls'));
      },
    });
  }
  return out;
}
