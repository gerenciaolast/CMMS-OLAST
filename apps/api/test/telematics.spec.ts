import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import * as XLSX from 'xlsx';
import { PrismaClient } from '@prisma/client';
import { ADMIN, RUN, TEST_DB, bootApp, createRunAdmin, login } from './helpers';
import { IturanMailService } from '../src/modules/telematics/ituran-mail.service';
import { ITURAN_SYSTEM_EMAIL } from '../src/modules/telematics/telematics.service';

/** Kilometraje GPS desde el reporte diario de Ituran (Vehicles_Management.xls). */
let app: INestApplication;
let token: string;
const prisma = new PrismaClient({ datasourceUrl: TEST_DB });
const P = (s: string) => `T${RUN.slice(-4)}${s}`.toUpperCase();
const ids: Record<string, string> = {};
const DAY = 86_400_000;

/** Reporte con la misma estructura que envía Ituran: título, encabezado en dos filas («Kilometraje» sobre «Actual»). */
function report(rows: [string, number | string][], format: XLSX.BookType = 'biff8') {
  const aoa: unknown[][] = [
    ['Administración de vehículos', '', '', '', '', '', '', '', '', '', 'DISCOLMETS'],
    [], [],
    ['', '', '', '', '', '', '', '', '', '', '', 'Conductor asignado', '', 'Kilometraje', '', 'Próximo'],
    ['Nombre', 'Placas', 'Grupo', 'Facturar a', 'Modelo', 'Año', 'ID etiqueta', 'Estado', 'Tipo de combustible', '', '', 'ID', 'Nombre', 'Actual', 'Programado', 'Revisión'],
    ...rows.map(([plate, km]) => [plate, plate, 'BOGOTA', '', 'CHEVROLET NHR', 2020, '', 'Activo', 'Diesel', '', '', '', '', km, '', '']),
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Vehicles Management');
  return XLSX.write(wb, { type: 'buffer', bookType: format }) as Buffer;
}
const upload = (buf: Buffer, name = 'Vehicles_Management.xls') =>
  request(app.getHttpServer()).post('/api/v1/telematics/ituran-report').auth(token, { type: 'bearer' }).attach('file', buf, name);

beforeAll(async () => {
  const email = `jefe-gps-${RUN}@olast.local`;
  await createRunAdmin(prisma, 'maintenance_manager', email);
  const user = await prisma.user.findFirstOrThrow({ where: { email } });
  app = await bootApp();
  token = (await login(app, email, ADMIN.password)).accessToken;
  const site = await prisma.site.findFirstOrThrow({ where: { organizationId: user.organizationId, code: 'BOG' } });
  const type = await prisma.vehicleType.create({ data: { code: `G${RUN.slice(-5)}`.toUpperCase(), name: `GPS ${RUN}`, maxDailyUsage: 500 } });
  const model = await prisma.vehicleModel.create({ data: { make: 'GPS', model: `M-${RUN}`, vehicleTypeId: type.id } });
  const twoDaysAgo = new Date(Date.now() - 2 * DAY);
  for (const [k, km, status] of [['A', 10_000, 'operational'], ['B', 20_000, 'operational'], ['C', 30_000, 'operational'], ['D', 40_000, 'retired'], ['E', 50_000, 'operational']] as const) {
    const v = await prisma.vehicle.create({ data: { organizationId: user.organizationId, siteId: site.id, vehicleModelId: model.id, plate: P(k), status, currentOdometer: km, lastReadingAt: twoDaysAgo } });
    await prisma.meterReading.create({ data: { vehicleId: v.id, value: km, accumulatedValue: km, readAt: twoDaysAgo, source: 'manual' } });
    ids[k] = v.id;
  }
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('reporte de Ituran', () => {
  it('registra el kilometraje GPS con las reglas de lectura de siempre', async () => {
    const r = await upload(report([
      [P('A'), 10_600.4], // +600 en 2 días: normal
      [P('B'), 25_000], // +5.000 en 2 días: supera 500/día → a validar
      [P('C'), 29_000], // menor al vigente → rechazado
      [P('D'), 41_000], // dado de baja → se ignora
      [P('E'), 50_000], // sin cambio
      ['ZZZ999', 1234], // no está en la flota
    ])).expect(201);
    expect(r.body).toMatchObject({ duplicate: false, account: 'DISCOLMETS', vehicles: 6, unchanged: [P('E')], retired: [P('D')] });
    expect(r.body.updated).toEqual([{ plate: P('A'), from: 10_000, to: 10_600 }]);
    expect(r.body.flagged.map((x: { plate: string }) => x.plate)).toEqual([P('B')]);
    expect(r.body.rejected.map((x: { plate: string }) => x.plate)).toEqual([P('C')]);
    expect(r.body.unknownPlates).toEqual([{ plate: 'ZZZ999', km: 1234, group: 'BOGOTA' }]);

    const a = await prisma.vehicle.findUniqueOrThrow({ where: { id: ids.A } });
    const b = await prisma.vehicle.findUniqueOrThrow({ where: { id: ids.B } });
    expect(a.currentOdometer).toBe(10_600);
    expect(b.currentOdometer).toBe(20_000); // la lectura «a validar» no mueve el vigente (no dispara alarmas falsas)
    const reading = await prisma.meterReading.findFirstOrThrow({ where: { vehicleId: ids.A, value: 10_600 } });
    const sys = await prisma.user.findFirstOrThrow({ where: { email: ITURAN_SYSTEM_EMAIL, organizationId: a.organizationId } });
    expect(reading).toMatchObject({ source: 'gps', userId: sys.id });
    expect(sys.active).toBe(false); // el usuario de sistema no puede iniciar sesión
    const note = await prisma.notification.findFirst({ where: { kind: 'telematics_review', body: { contains: P('B') } } });
    expect(note).not.toBeNull();
  });

  it('acepta también .xlsx y rechaza un archivo que no es el reporte', async () => {
    await upload(report([[P('A'), 10_700]], 'xlsx'), 'Vehicles_Management.xlsx').expect(201);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Otra cosa', 'Valor'], ['x', 1]]), 'Hoja1');
    const r = await upload(XLSX.write(wb, { type: 'buffer', bookType: 'biff8' }) as Buffer, 'otro.xls').expect(422);
    expect(r.body.code).toBe('ITURAN_REPORT_INVALID');
    const h = await request(app.getHttpServer()).get('/api/v1/telematics/imports').auth(token, { type: 'bearer' }).expect(200);
    expect(h.body[0]).toMatchObject({ status: 'failed', filename: 'otro.xls' });
  });

  it('lee el correo: procesa el adjunto del reporte una sola vez e ignora los demás correos', async () => {
    const mail = app.get(IturanMailService);
    const msgId = `<ituran-${RUN}@test>`;
    mail.reader = async () => [
      { messageId: msgId, receivedAt: new Date(), from: 'reportes@ituran', subject: 'Vehicles Management', attachments: [{ filename: 'Vehicles_Management.xls', content: report([[P('A'), 10_800]]) }] },
      { messageId: `<otro-${RUN}@test>`, receivedAt: new Date(), from: 'alguien@x', subject: 'Factura', attachments: [{ filename: 'factura.xlsx', content: Buffer.from('x') }] },
    ];
    const org = (await prisma.vehicle.findUniqueOrThrow({ where: { id: ids.A } })).organizationId;
    const first = await mail.check(org);
    expect(first).toMatchObject({ found: 1, imported: [msgId], error: null });
    expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: ids.A } })).currentOdometer).toBe(10_800);
    const again = await mail.check(org);
    expect(again.imported).toEqual([]); // mismo correo: no se procesa dos veces

    mail.reader = async () => { throw new Error('Invalid credentials'); };
    expect(await mail.check(org)).toMatchObject({ error: 'Invalid credentials', imported: [] });
    expect(mail.status().lastError).toBe('Invalid credentials');
  });

  it('la revisión programada no busca antes de las 8:15 (hora de Colombia)', async () => {
    const mail = app.get(IturanMailService);
    const sevenAm = new Date(); sevenAm.setUTCHours(12, 0, 0, 0); // 07:00 en Bogotá
    expect(await mail.tick(sevenAm)).toEqual({ skipped: 'antes de la hora de inicio' });
  });

  it('sin configuración de correo, «revisar ahora» lo explica', async () => {
    const r = await request(app.getHttpServer()).post('/api/v1/telematics/check-mail').auth(token, { type: 'bearer' }).expect(503);
    expect(r.body.code).toBe('MAIL_NOT_CONFIGURED');
    const s = await request(app.getHttpServer()).get('/api/v1/telematics/status').auth(token, { type: 'bearer' }).expect(200);
    expect(s.body.mail.configured).toBe(false);
  });
});
