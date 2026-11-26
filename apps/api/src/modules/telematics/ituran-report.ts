import * as XLSX from 'xlsx';
import { normalizePlate } from '@cmms/domain';

/**
 * Lector del reporte «Administración de vehículos» (Vehicles_Management.xls) que Ituran envía por correo.
 * Estructura conocida (nov-2026): encabezados en dos filas; la segunda tiene «Placas» y, bajo «Kilometraje», «Actual».
 * Las columnas se ubican por su nombre, no por su posición, para tolerar columnas nuevas o reordenadas.
 */
export interface IturanRow { plate: string; odometer: number; group: string | null; model: string | null }
export interface IturanReport { account: string | null; rows: IturanRow[]; skipped: { row: number; reason: string }[] }

export class IturanReportError extends Error {}

const norm = (v: unknown) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

export function parseIturanReport(file: Buffer): IturanReport {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(file, { type: 'buffer', cellDates: false });
  } catch {
    throw new IturanReportError('El archivo no es un Excel legible');
  }
  const ws = wb.Sheets[wb.SheetNames[0]!];
  if (!ws) throw new IturanReportError('El archivo no tiene hojas');
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: '' });

  // Fila de encabezados: la que tiene «Placas» (o «Placa»).
  const hdr = grid.findIndex((r) => r.some((c) => /^placas?$/.test(norm(c))));
  if (hdr < 0) throw new IturanReportError('No se encontró la columna «Placas»: el formato del reporte de Ituran cambió');
  const head = grid[hdr]!;
  const above = grid[hdr - 1] ?? [];
  const col = (re: RegExp) => head.findIndex((c) => re.test(norm(c)));
  const plateCol = col(/^placas?$/);
  // «Actual» debajo de «Kilometraje» (encabezado de dos filas); como respaldo, una columna «Kilometraje actual».
  let kmCol = head.findIndex((c, i) => norm(c) === 'actual' && [i, i - 1].some((j) => norm(above[j]).startsWith('kilometraje')));
  if (kmCol < 0) kmCol = col(/^kilometraje( actual)?$|^odometro$/);
  if (kmCol < 0) throw new IturanReportError('No se encontró la columna de kilometraje «Actual»: el formato del reporte de Ituran cambió');
  const groupCol = col(/^grupo$/);
  const modelCol = col(/^modelo$/);

  const account = grid.slice(0, hdr).flat().map((c) => String(c ?? '').trim()).filter((c) => c && !/administraci/i.test(c))[0] ?? null;
  const rows: IturanRow[] = [];
  const skipped: IturanReport['skipped'] = [];
  for (let i = hdr + 1; i < grid.length; i++) {
    const r = grid[i]!;
    const plate = normalizePlate(String(r[plateCol] ?? ''));
    if (!plate) continue;
    const raw = r[kmCol];
    const km = typeof raw === 'number' ? raw : Number(String(raw).replace(/\./g, '').replace(',', '.'));
    if (!Number.isFinite(km) || km <= 0) {
      skipped.push({ row: i + 1, reason: `${plate}: sin kilometraje` });
      continue;
    }
    rows.push({
      plate,
      odometer: Math.round(km),
      group: groupCol >= 0 ? String(r[groupCol] ?? '').trim() || null : null,
      model: modelCol >= 0 ? String(r[modelCol] ?? '').trim() || null : null,
    });
  }
  if (!rows.length) throw new IturanReportError('El reporte no trae vehículos con kilometraje');
  return { account, rows, skipped };
}
