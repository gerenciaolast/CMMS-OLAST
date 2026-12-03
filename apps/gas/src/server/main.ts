/// <reference types="google-apps-script" />
import { SheetsDb } from './db';
import { dispatch, READ_ONLY, type ApiDeps } from './api';
import { GasPlatform, gmailReportFinder, props, readExcelBook, readExcelGrid } from './gas-platform';
import { ensureAdmin, ensureTables, importMigration, seedCatalogs, type MigrationFile } from './setup';
import { evaluateDocuments } from './vehicles';
import { recomputeAll } from './pm';
import { ITURAN_SENDER, ituranTick } from './ituran';
import type { Db } from './db';
import { purgeSessions } from './auth';
import { systemUser } from './context';
import type { Vehicle } from './schema';

/**
 * Punto de entrada de Apps Script. build.mjs genera las funciones globales que Google necesita
 * (doGet, api, instalar, activadores) y las conecta con estas.
 */
const excelBlob = (b64: string, name: string) => Utilities.newBlob(Utilities.base64Decode(b64), name.endsWith('x') ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/vnd.ms-excel', name);

/** Remitente configurado (Configuración → Ituran); por defecto el de Ituran. */
const ituranSender = (db: Db) => String(db.get<{ key: string; value: string }>('settings', 'ituran.from')?.value || ITURAN_SENDER).trim() || null;

function deps(): ApiDeps {
  const id = props().getProperty('DB_ID');
  if (!id) throw new Error('El CMMS no está instalado: ejecute la función «instalar» desde el editor de Apps Script.');
  const db = new SheetsDb(() => SpreadsheetApp.openById(id) as never, CacheService.getScriptCache() as never);
  return {
    db,
    p: new GasPlatform(),
    findReports: (since) => gmailReportFinder(since, ituranSender(db)),
    readGrid: (b64, name) => readExcelGrid(excelBlob(b64, name)),
    readBook: (b64, name) => readExcelBook(excelBlob(b64, name)),
    exportSheet: (title, rows) => {
      const ss = SpreadsheetApp.create(`${title} · CMMS OLAST`);
      DriveApp.getFileById(ss.getId()).moveTo(DriveApp.getFolderById(props().getProperty('ROOT_FOLDER_ID')!));
      const width = Math.max(...rows.map((r) => r.length));
      ss.getSheets()[0]!.getRange(1, 1, rows.length, width).setValues(rows.map((r) => [...r, ...Array(width - r.length).fill('')]));
      ss.getSheets()[0]!.setFrozenRows(2);
      return ss.getUrl();
    },
  };
}

function withLock<T>(fn: () => T): T {
  const lock = LockService.getScriptLock();
  lock.waitLock(30_000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

export function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('CMMS OLAST')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setFaviconUrl('https://www.olast.co/favicon.ico');
}

/** Llamada desde la web (google.script.run.api). Las escrituras van con bloqueo para no pisarse en la hoja. */
export function api(token: string | null, method: string, args: Record<string, unknown>) {
  const run = () => dispatch(deps(), token, method, args ?? {});
  return READ_ONLY.has(method) ? run() : withLock(run);
}

/** Foto guardada en Drive, como data URL (solo con sesión). */
export function photo(token: string, id: string) {
  const d = deps();
  const r = dispatch(d, token, 'me', {});
  if (!r.ok) return null;
  return d.p.imageDataUrl(id);
}

/**
 * INSTALACIÓN (ejecutar una vez desde el editor): crea la carpeta «CMMS OLAST» con la hoja de datos, la carpeta de fotos,
 * los catálogos, el usuario administrador y los activadores. Si existe un archivo «cmms-migracion.json» en Mi unidad,
 * importa los datos del CMMS anterior.
 */
export function instalar() {
  const p = props();
  const root = p.getProperty('ROOT_FOLDER_ID') ? DriveApp.getFolderById(p.getProperty('ROOT_FOLDER_ID')!) : DriveApp.createFolder('CMMS OLAST');
  p.setProperty('ROOT_FOLDER_ID', root.getId());
  if (!p.getProperty('PHOTOS_FOLDER_ID')) p.setProperty('PHOTOS_FOLDER_ID', root.createFolder('Fotos').getId());
  if (!p.getProperty('TEMP_FOLDER_ID')) p.setProperty('TEMP_FOLDER_ID', root.createFolder('Temporal').getId());
  if (!p.getProperty('DB_ID')) {
    const ss = SpreadsheetApp.create('CMMS OLAST · Base de datos');
    DriveApp.getFileById(ss.getId()).moveTo(root);
    p.setProperty('DB_ID', ss.getId());
  }
  const d = deps();
  return withLock(() => {
    ensureTables(d.db);
    const files = DriveApp.getFilesByName('cmms-migracion.json');
    let migrated: ReturnType<typeof importMigration> | null = null;
    if (files.hasNext() && !p.getProperty('MIGRATED_AT')) {
      const file = files.next();
      migrated = importMigration(d.db, d.p, JSON.parse(file.getBlob().getDataAsString('UTF-8')) as MigrationFile);
      p.setProperty('MIGRATED_AT', new Date().toISOString());
      file.setTrashed(true); // contiene datos de la empresa: no se deja suelto en Drive
    }
    seedCatalogs(d.db, d.p);
    const admin = ensureAdmin(d.db, d.p);
    // Elimina la hoja vacía que crea Google por defecto.
    const ss = SpreadsheetApp.openById(p.getProperty('DB_ID')!);
    const blank = ss.getSheetByName('Hoja 1') ?? ss.getSheetByName('Sheet1');
    if (blank && ss.getSheets().length > 1) ss.deleteSheet(blank);
    instalarActivadores();
    const lines = ['CMMS OLAST instalado.', `Base de datos: ${ss.getUrl()}`];
    if (admin) lines.push(`Usuario administrador: ${admin.username} · clave temporal: ${admin.password}`);
    if (migrated) {
      lines.push(`Datos migrados: ${Object.entries(migrated.counts).map(([t, n]) => `${t} ${n}`).join(', ')}`);
      lines.push('Claves temporales de los usuarios migrados (entréguelas en persona; se pide cambiarlas al ingresar):');
      for (const c of migrated.credentials) lines.push(`  ${c.username} (${c.fullName}, ${c.role}): ${c.password}`);
    }
    lines.push('Siguiente paso: Implementar → Nueva implementación → Aplicación web.');
    Logger.log(lines.join('\n'));
    return lines.join('\n');
  });
}

function instalarActivadores() {
  for (const t of ScriptApp.getProjectTriggers()) ScriptApp.deleteTrigger(t);
  ScriptApp.newTrigger('cadaQuinceMinutos').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('cadaSeisHoras').timeBased().everyHours(6).create();
  ScriptApp.newTrigger('diario').timeBased().atHour(6).everyDays(1).create();
}

const sys = () => { const d = deps(); return { db: d.db, p: d.p, user: systemUser() }; };

/** Cada 15 min: lectura del reporte de Ituran (desde las 8:15; aviso a las 12:00 si no llegó). */
export function cadaQuinceMinutos() {
  withLock(() => { const ctx = sys(); ituranTick(ctx, (since) => gmailReportFinder(since, ituranSender(ctx.db))); });
}

/** Cada 6 h: recálculo del preventivo (alarmas por tiempo aunque no haya km nuevos). */
export function cadaSeisHoras() {
  withLock(() => recomputeAll(sys()));
}

/** Diario 6 a. m.: documentos vencidos (bloqueo/desbloqueo) y limpieza de sesiones. */
export function diario() {
  withLock(() => {
    const ctx = sys();
    for (const v of ctx.db.all<Vehicle>('vehicles').filter((x) => x.status !== 'retired')) evaluateDocuments(ctx, v.id);
    purgeSessions(ctx.db, ctx.p);
  });
}
