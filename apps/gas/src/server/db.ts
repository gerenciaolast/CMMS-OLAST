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

  constructor(private readonly ss: SpreadsheetLike) {}

  private sheet(t: Table): SheetLike {
    const known = this.sheets.get(t);
    if (known) return known;
    let sh = this.ss.getSheetByName(t);
    if (!sh) {
      sh = this.ss.insertSheet(t);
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
    return { ...r } as T;
  }
  remove(t: Table, key: string) {
    const e = this.load(t);
    const at = e.rowNo.get(key);
    if (at == null) return;
    this.sheet(t).deleteRow(at);
    this.cache.delete(t); // los números de fila cambiaron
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
  }
}
