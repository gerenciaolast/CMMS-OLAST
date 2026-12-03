import { BOOLEAN, NUMERIC, TABLES, UNTYPED, keyOf, type Table, type TableDef } from './schema';

/**
 * Acceso a datos. En producción cada tabla es una pestaña de Google Sheets (SheetsDb); en las pruebas, MemoryDb.
 * Las lecturas se cargan una vez por solicitud y se indexan por clave; las escrituras van directo a la hoja.
 */
export type Row = Record<string, unknown>;

export interface Db {
  all<T = Row>(t: Table): T[];
  get<T = Row>(t: Table, key: string): T | undefined;
  insert<T = Row>(t: Table, row: T): T;
  update<T = Row>(t: Table, key: string, patch: Partial<T>): T;
  remove(t: Table, key: string): void;
  /** Reemplaza todas las filas (instalación / migración). */
  replaceAll(t: Table, rows: Row[]): void;
  /** Olvida la memoria compartida (p. ej. después de editar la hoja a mano). */
  forget?(): void;
}

export class NotFound extends Error {}

export class MemoryDb implements Db {
  private readonly data = new Map<Table, Row[]>();
  private rows(t: Table) {
    if (!this.data.has(t)) this.data.set(t, []);
    return this.data.get(t)!;
  }
  all<T>(t: Table): T[] {
    return this.rows(t).map((r) => structuredClone(r)) as T[];
  }
  get<T>(t: Table, key: string): T | undefined {
    const k = keyOf(t);
    const r = this.rows(t).find((x) => x[k] === key);
    return r ? (structuredClone(r) as T) : undefined;
  }
  insert<T>(t: Table, row: T): T {
    this.rows(t).push(normalize(t, row as Row));
    return row;
  }
  update<T>(t: Table, key: string, patch: Partial<T>): T {
    const k = keyOf(t);
    const r = this.rows(t).find((x) => x[k] === key);
    if (!r) throw new NotFound(`${t} ${key}`);
    Object.assign(r, patch);
    return structuredClone(r) as T;
  }
  remove(t: Table, key: string) {
    const k = keyOf(t);
    this.data.set(t, this.rows(t).filter((x) => x[k] !== key));
  }
  replaceAll(t: Table, rows: Row[]) {
    this.data.set(t, rows.map((r) => normalize(t, r)));
  }
}

/** Completa las columnas faltantes con null (igual que una fila nueva en la hoja). */
function normalize(t: Table, row: Row): Row {
  const out: Row = {};
  for (const c of (TABLES[t] as TableDef).columns) out[c] = row[c] === undefined ? null : row[c];
  return out;
}

// ───── Google Sheets ─────

/** Lo mínimo de SpreadsheetApp que usa SheetsDb (permite probarlo con un simulador). */
export interface SheetLike {
  getLastRow(): number;
  getLastColumn(): number;
  getRange(row: number, col: number, rows?: number, cols?: number): { getValues(): unknown[][]; setValues(v: unknown[][]): unknown; setNumberFormat(f: string): unknown };
  appendRow(values: unknown[]): unknown;
  deleteRow(row: number): unknown;
  setFrozenRows(n: number): unknown;
  clearContents(): unknown;
}
export interface SpreadsheetLike {
  getSheetByName(name: string): SheetLike | null;
  insertSheet(name: string): SheetLike;
}

/** Lo mínimo de CacheService (memoria compartida de Google, valores de texto de hasta 100 KB). */
export interface CacheLike {
  get(key: string): string | null;
  getAll(keys: string[]): Record<string, string>;
  put(key: string, value: string, seconds: number): void;
  putAll(values: Record<string, string>, seconds: number): void;
}

/** Duración de la memoria: si alguien edita la hoja a mano, el cambio se ve a más tardar en este tiempo. */
export const CACHE_SECONDS = 30 * 60;
const CHUNK = 90_000;

export function toCell(t: Table, col: string, v: unknown): string {
  if (v == null) return '';
  const def = TABLES[t] as TableDef;
  if (def.json?.includes(col)) return JSON.stringify(v);
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

export function fromCell(t: Table, col: string, v: unknown): unknown {
  if (v instanceof Date) return v.toISOString(); // por si alguien escribió a mano una fecha en la hoja
  const s = v == null ? '' : String(v);
  if (s === '') return (TABLES[t] as TableDef).json?.includes(col) ? (col === 'attributes' || col === 'summary' || col === 'detail' ? {} : null) : null;
  const def = TABLES[t] as TableDef;
  if (def.json?.includes(col)) {
    try { return JSON.parse(s); } catch { return null; }
  }
  if (!UNTYPED.has(t) && NUMERIC.has(col)) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  if (!UNTYPED.has(t) && BOOLEAN.has(col)) return s === 'true' || s === 'TRUE';
  return s;
}

export class SheetsDb implements Db {
  /** Caché por solicitud: filas, número de fila en la hoja e índice por clave. */
  private readonly cache = new Map<Table, { rows: Row[]; rowNo: Map<string, number> }>();
  private readonly sheets = new Map<Table, SheetLike>();
  private opened: SpreadsheetLike | null = null;

  /**
   * `ss` puede ser la hoja o una función que la abre: así una consulta que se sirve desde la memoria (CacheService)
   * ni siquiera abre la hoja de cálculo, que es lo más lento en Apps Script.
   */
  constructor(private readonly ss: SpreadsheetLike | (() => SpreadsheetLike), private readonly shared: CacheLike | null = null) {}

  private book(): SpreadsheetLike {
    if (!this.opened) this.opened = typeof this.ss === 'function' ? this.ss() : this.ss;
    return this.opened;
  }

  // ── Memoria compartida entre solicitudes (versión por tabla: cada escritura cambia la versión) ──
  private version(t: Table, renew = false): string {
    if (!this.shared) return '';
    let v = renew ? null : this.shared.get(`v:${t}`);
    if (!v) {
      v = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
      this.shared.put(`v:${t}`, v, CACHE_SECONDS * 2);
    }
    return v;
  }
  private fromShared(t: Table): { rows: Row[]; rowNo: Map<string, number> } | null {
    if (!this.shared) return null;
    try {
      const v = this.version(t);
      const n = Number(this.shared.get(`d:${t}:${v}:n`) ?? 'NaN');
      if (!Number.isInteger(n) || n < 0) return null;
      const keys = Array.from({ length: n }, (_, i) => `d:${t}:${v}:${i}`);
      const parts = n ? this.shared.getAll(keys) : {};
      if (keys.some((k) => parts[k] == null)) return null;
      const pairs = JSON.parse(keys.map((k) => parts[k]).join('') || '[]') as [number, Row][];
      const k = keyOf(t);
      return { rows: pairs.map((x) => x[1]), rowNo: new Map(pairs.map((x) => [String(x[1][k]), x[0]])) };
    } catch {
      return null;
    }
  }
  private toShared(t: Table, version: string, e: { rows: Row[]; rowNo: Map<string, number> }) {
    if (!this.shared) return;
    try {
      const k = keyOf(t);
      const text = JSON.stringify(e.rows.map((r) => [e.rowNo.get(String(r[k])), r]));
      const out: Record<string, string> = {};
      let n = 0;
      for (let i = 0; i < text.length; i += CHUNK) out[`d:${t}:${version}:${n++}`] = text.slice(i, i + CHUNK);
      out[`d:${t}:${version}:n`] = String(n);
      this.shared.putAll(out, CACHE_SECONDS);
    } catch { /* si la memoria está llena se sigue leyendo de la hoja */ }
  }
  forget() {
    for (const t of Object.keys(TABLES) as Table[]) this.touched(t);
    this.cache.clear();
  }
  /** Tras escribir: la próxima lectura (de cualquier solicitud) vuelve a la hoja. */
  private touched(t: Table) {
    if (this.shared) try { this.version(t, true); } catch { /* sin memoria */ }
  }

  private sheet(t: Table): SheetLike {
    const known = this.sheets.get(t);
    if (known) return known;
    let sh = this.book().getSheetByName(t);
    if (!sh) {
      sh = this.book().insertSheet(t);
      const cols = (TABLES[t] as TableDef).columns;
      sh.getRange(1, 1, 1, cols.length).setValues([cols]);
      sh.setFrozenRows(1);
    }
    this.sheets.set(t, sh);
    return sh;
  }

  private load(t: Table) {
    const hit = this.cache.get(t);
    if (hit) return hit;
    const mem = this.fromShared(t);
    if (mem) { this.cache.set(t, mem); return mem; }
    const version = this.version(t); // se toma ANTES de leer: si alguien escribe mientras tanto, esta copia queda obsoleta y no se usa
    const sh = this.sheet(t);
    const cols = (TABLES[t] as TableDef).columns;
    // Una sola lectura con el encabezado: si la versión nueva agregó columnas al final, se completa el encabezado.
    const all = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), cols.length).getValues();
    if (cols.some((c, j) => all[0]?.[j] !== c)) sh.getRange(1, 1, 1, cols.length).setValues([cols]);
    const values = all.slice(1);
    const k = keyOf(t);
    const rows: Row[] = [];
    const rowNo = new Map<string, number>();
    values.forEach((v, i) => {
      if (v.every((c) => c === '' || c == null)) return;
      const r: Row = {};
      cols.forEach((c, j) => (r[c] = fromCell(t, c, v[j])));
      rows.push(r);
      rowNo.set(String(r[k]), i + 2);
    });
    const entry = { rows, rowNo };
    this.cache.set(t, entry);
    this.toShared(t, version, entry);
    return entry;
  }

  private write(t: Table, rowIndex: number, r: Row) {
    const cols = (TABLES[t] as TableDef).columns;
    const range = this.sheet(t).getRange(rowIndex, 1, 1, cols.length);
    range.setNumberFormat('@');
    range.setValues([cols.map((c) => toCell(t, c, r[c]))]);
  }

  all<T>(t: Table): T[] {
    return this.load(t).rows.map((r) => ({ ...r })) as T[];
  }
  get<T>(t: Table, key: string): T | undefined {
    const e = this.load(t);
    const i = e.rowNo.get(key);
    if (i == null) return undefined;
    const k = keyOf(t);
    const r = e.rows.find((x) => x[k] === key);
    return r ? ({ ...r } as T) : undefined;
  }
  insert<T>(t: Table, row: T): T {
    // No se lee la tabla para insertar (historiales como audit y notificaciones crecen sin parar).
    const e = this.cache.get(t);
    const r = normalize(t, row as Row);
    const sh = this.sheet(t);
    const at = Math.max(sh.getLastRow(), 1) + 1;
    this.write(t, at, r);
    if (e) { e.rows.push(r); e.rowNo.set(String(r[keyOf(t)]), at); }
    this.touched(t);
    return row;
  }
  update<T>(t: Table, key: string, patch: Partial<T>): T {
    const e = this.load(t);
    const at = e.rowNo.get(key);
    const k = keyOf(t);
    const r = e.rows.find((x) => x[k] === key);
    if (at == null || !r) throw new NotFound(`${t} ${key}`);
    Object.assign(r, patch);
    this.write(t, at, r);
    this.touched(t);
    return { ...r } as T;
  }
  remove(t: Table, key: string) {
    const e = this.load(t);
    const at = e.rowNo.get(key);
    if (at == null) return;
    this.sheet(t).deleteRow(at);
    this.cache.delete(t); // los números de fila cambiaron
    this.touched(t);
  }
  replaceAll(t: Table, rows: Row[]) {
    const sh = this.sheet(t);
    const cols = (TABLES[t] as TableDef).columns;
    sh.clearContents();
    sh.getRange(1, 1, 1, cols.length).setValues([cols]);
    if (rows.length) {
      const range = sh.getRange(2, 1, rows.length, cols.length);
      range.setNumberFormat('@');
      range.setValues(rows.map((r) => cols.map((c) => toCell(t, c, r[c]))));
    }
    this.cache.delete(t);
    this.touched(t);
  }
}
