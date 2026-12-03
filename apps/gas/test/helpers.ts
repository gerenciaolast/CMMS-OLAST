import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { MemoryDb, type CacheLike, type SheetLike, type SpreadsheetLike } from '../src/server/db';
import type { Platform } from '../src/server/platform';

/** Plataforma de pruebas: Node.js, reloj controlable, correos y fotos en memoria. */
export class TestPlatform implements Platform {
  clock = new Date('2026-11-28T15:00:00Z'); // 10:00 en Bogotá
  timeZone = 'America/Bogota';
  mails: { to: string[]; subject: string; body: string }[] = [];
  images = new Map<string, string>();
  now() { return new Date(this.clock); }
  localDay(d: Date) { return d.toLocaleDateString('en-CA', { timeZone: this.timeZone }); }
  localTime(d: Date) { return d.toLocaleTimeString('en-GB', { timeZone: this.timeZone, hour: '2-digit', minute: '2-digit', hour12: false }); }
  uuid() { return randomUUID(); }
  randomToken() { return randomBytes(24).toString('hex'); }
  sha256Hex(t: string) { return createHash('sha256').update(t).digest('hex'); }
  hmacSha256(key: number[], msg: number[]) { return [...createHmac('sha256', Buffer.from(key.map((b) => (b + 256) % 256))).update(Buffer.from(msg.map((b) => (b + 256) % 256))).digest()]; }
  sendMail(to: string[], subject: string, body: string) { this.mails.push({ to, subject, body }); return null; }
  saveImage(name: string, _mime: string, base64: string) { const id = `img-${this.images.size + 1}`; this.images.set(id, base64); return id; }
  imageDataUrl(id: string) { const b = this.images.get(id); return b ? `data:image/png;base64,${b}` : null; }
  advance(ms: number) { this.clock = new Date(this.clock.getTime() + ms); }
}

/** Simulador mínimo de una hoja de Google Sheets (para probar SheetsDb sin Google). */
export class FakeSheet implements SheetLike {
  cells: unknown[][] = [];
  formats: string[][] = [];
  frozen = 0;
  getLastRow() { let n = this.cells.length; while (n > 0 && (this.cells[n - 1] ?? []).every((c) => c === '' || c == null)) n--; return n; }
  getLastColumn() { return Math.max(0, ...this.cells.map((r) => r.length)); }
  getRange(row: number, col: number, rows = 1, cols = 1) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- el rango simulado devuelve funciones que leen la hoja
    const self = this;
    return {
      getValues() { return Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => self.cells[row - 1 + i]?.[col - 1 + j] ?? '')); },
      setValues(v: unknown[][]) { v.forEach((r, i) => r.forEach((c, j) => { (self.cells[row - 1 + i] ??= [])[col - 1 + j] = c; })); return this; },
      setNumberFormat(f: string) { for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) (self.formats[row - 1 + i] ??= [])[col - 1 + j] = f; return this; },
    };
  }
  appendRow(values: unknown[]) { this.cells.push([...values]); return this; }
  deleteRow(row: number) { this.cells.splice(row - 1, 1); return this; }
  setFrozenRows(n: number) { this.frozen = n; return this; }
  clearContents() { this.cells = []; return this; }
}
export class FakeSpreadsheet implements SpreadsheetLike {
  sheets = new Map<string, FakeSheet>();
  getSheetByName(n: string) { return this.sheets.get(n) ?? null; }
  insertSheet(n: string) { const s = new FakeSheet(); this.sheets.set(n, s); return s; }
}

/** Simulador de CacheService (memoria compartida entre solicitudes). */
export class FakeCache implements CacheLike {
  data = new Map<string, string>();
  get(k: string) { return this.data.get(k) ?? null; }
  getAll(keys: string[]) { const o: Record<string, string> = {}; for (const k of keys) { const v = this.data.get(k); if (v != null) o[k] = v; } return o; }
  put(k: string, v: string) { if (v.length > 100_000) throw new Error('valor muy grande'); this.data.set(k, v); }
  putAll(values: Record<string, string>) { for (const [k, v] of Object.entries(values)) this.put(k, v); }
}

export const newDb = () => new MemoryDb();
