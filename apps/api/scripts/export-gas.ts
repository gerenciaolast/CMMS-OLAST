/**
 * Exporta la base PostgreSQL del CMMS al archivo de migración del MVP en Google Apps Script (apps/gas).
 *
 *   pnpm --filter @cmms/api gas:export [ruta-salida.json]     (por defecto: ./cmms-migracion.json)
 *
 * El archivo contiene datos de la empresa (placas, costos, conductores): NO se sube al repositorio.
 * Se copia a «Mi unidad» de gerencia@olast.co y se ejecuta «instalar» en Apps Script: lo importa y lo envía a la papelera.
 * No se exportan claves (cada usuario recibe una clave temporal) ni fotos (quedan en el servidor anterior).
 */
import { writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const dayOf = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const n = (x: unknown) => (x == null ? null : Number(x));

async function main() {
  const out = process.argv[2] ?? 'cmms-migracion.json';
  const [sites, roles, users, userSites, types, models, docTypes, vehicles, statusLog, readings, drivers, vDrivers, vDocs, plans, routines, routineTasks, schedules,
    requests, orders, tasks, failures, events, attachments, templates, items, inspections, results, counters, notifications, telematics, suppliers, siteLog] = await Promise.all([
    prisma.site.findMany({ where: { deletedAt: null } }), prisma.role.findMany(), prisma.user.findMany({ where: { deletedAt: null } }), prisma.userSite.findMany(),
    prisma.vehicleType.findMany(), prisma.vehicleModel.findMany(), prisma.documentType.findMany(), prisma.vehicle.findMany(), prisma.vehicleStatusLog.findMany(),
    prisma.meterReading.findMany({ where: { meterType: 'odometer' } }), prisma.driver.findMany(), prisma.vehicleDriver.findMany(), prisma.vehicleDocument.findMany(),
    prisma.maintenancePlan.findMany(), prisma.pmRoutine.findMany(), prisma.pmRoutineTask.findMany(), prisma.vehiclePmSchedule.findMany(),
    prisma.workRequest.findMany(), prisma.workOrder.findMany({ include: { supplier: true } }), prisma.workOrderTask.findMany(), prisma.failureRecord.findMany(), prisma.workOrderEvent.findMany(),
    prisma.attachment.findMany(), prisma.checklistTemplate.findMany(), prisma.checklistItem.findMany(), prisma.inspection.findMany(), prisma.inspectionResult.findMany(),
    prisma.counter.findMany(), prisma.notification.findMany(), prisma.telematicsImport.findMany(), prisma.supplier.findMany(), prisma.vehicleSiteLog.findMany(),
  ]);

  const roleCode = new Map(roles.map((r) => [r.id, r.code]));
  const typeCode = new Map(types.map((t) => [t.id, t.code]));
  const docCode = new Map(docTypes.map((t) => [t.id, t.code]));
  const GLOBAL = new Set(['admin', 'maintenance_manager', 'management']);

  // Usuarios: el ingreso pasa de correo a usuario sencillo (parte del correo antes de @).
  const taken = new Set<string>();
  const username = (email: string) => {
    const base = (email.split('@')[0] ?? 'usuario').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9._-]/g, '').slice(0, 36).padEnd(3, '0');
    let u = base, i = 2;
    while (taken.has(u)) u = `${base}${i++}`;
    taken.add(u);
    return u;
  };

  // Checklist: en PostgreSQL hay una plantilla por tipo de vehículo; en Sheets es una sola lista con «solo para tipos».
  const tplType = new Map(templates.filter((t) => t.active).map((t) => [t.id, typeCode.get(t.vehicleTypeId)!]));
  const byText = new Map<string, { id: string; sequence: number; text: string; componentCode: string | null; isCritical: boolean; requiresPhotoOnFail: boolean; types: Set<string> }>();
  const itemAlias = new Map<string, string>();
  for (const it of items.sort((a, b) => a.sequence - b.sequence)) {
    const t = tplType.get(it.checklistTemplateId);
    if (!t) continue;
    const key = it.text.trim().toUpperCase();
    const hit = byText.get(key) ?? { id: it.id, sequence: it.sequence, text: it.text, componentCode: it.componentCode, isCritical: it.isCritical, requiresPhotoOnFail: it.requiresPhotoOnFail, types: new Set<string>() };
    hit.types.add(t);
    byText.set(key, hit);
    itemAlias.set(it.id, hit.id);
  }
  for (const it of items) if (!itemAlias.has(it.id)) itemAlias.set(it.id, it.id);
  const allTypes = new Set(tplType.values());

  const photosOf = (pred: (a: (typeof attachments)[number]) => boolean) => attachments.filter(pred).length;

  const tables = {
    sites: sites.map((s) => ({ id: s.id, code: s.code, name: s.name, city: s.city, active: s.active })),
    users: users.map((u) => {
      const role = roleCode.get(u.roleId) ?? 'driver';
      return {
        id: u.id, username: username(u.email), fullName: u.fullName.toUpperCase(), email: u.email, role, siteIds: GLOBAL.has(role) ? null : userSites.filter((x) => x.userId === u.id).map((x) => x.siteId),
        active: u.active, lastLoginAt: iso(u.lastLoginAt), createdAt: iso(u.createdAt),
      };
    }),
    vehicle_types: types.map((t) => ({ code: t.code, name: t.name, maxDailyUsage: t.maxDailyUsage })),
    vehicle_models: models.map((m) => ({ id: m.id, make: m.make, model: m.model, typeCode: typeCode.get(m.vehicleTypeId) })),
    vehicles: vehicles.map((v) => ({
      id: v.id, plate: v.plate, siteId: v.siteId, modelId: v.vehicleModelId, status: v.status, statusReason: v.statusReason, year: v.year, vin: v.vin, engineNumber: v.engineNumber, color: v.color,
      serviceType: v.serviceType, ownership: v.ownership, titleHolder: v.titleHolder, loadCapacityKg: v.loadCapacityKg, criticality: v.criticality, criticalityScore: v.criticalityScore,
      currentOdometer: v.currentOdometer, lastReadingAt: iso(v.lastReadingAt), maintenancePlanId: v.maintenancePlanId,
      attributes: { ...(v.attributes as object), internalCode: v.internalCode, registrationCity: v.registrationCity, costCenter: v.costCenter, acquisitionDate: dayOf(v.acquisitionDate), inServiceDate: dayOf(v.inServiceDate) },
      notes: v.notes, retiredAt: dayOf(v.retiredAt), createdAt: iso(v.createdAt), updatedAt: iso(v.updatedAt),
    })),
    site_log: siteLog.map((l) => ({ id: l.id, vehicleId: l.vehicleId, siteId: l.siteId, startedAt: iso(l.startedAt), endedAt: iso(l.endedAt), reason: l.reason, userId: l.userId })),
    status_log: statusLog.map((l) => ({ id: l.id, vehicleId: l.vehicleId, status: l.status, reason: l.reason, startedAt: iso(l.startedAt), endedAt: iso(l.endedAt), workOrderId: l.workOrderId, userId: l.userId, source: l.source })),
    readings: readings.map((r) => ({ id: r.id, vehicleId: r.vehicleId, value: r.value, readAt: iso(r.readAt), source: r.source, isFlagged: r.isFlagged, flagReason: r.flagReason, userId: r.userId, createdAt: iso(r.createdAt) })),
    drivers: drivers.map((d) => ({ id: d.id, fullName: d.fullName, documentId: d.documentId, phone: d.phone, licenseCategory: d.licenseCategory, licenseExpiry: dayOf(d.licenseExpiry), siteId: d.siteId, userId: d.userId, active: d.active })),
    vehicle_drivers: vDrivers.map((d) => ({ id: `${d.vehicleId}:${d.driverId}`, vehicleId: d.vehicleId, driverId: d.driverId, isPrimary: d.isPrimary })),
    document_types: docTypes.map((t) => ({ code: t.code, name: t.name, isBlocking: t.isBlocking, alertDays: t.alertDays })),
    vehicle_documents: vDocs.map((d) => ({ id: d.id, vehicleId: d.vehicleId, typeCode: docCode.get(d.documentTypeId), number: d.number, issuer: d.issuer, issuedAt: dayOf(d.issuedAt), expiresAt: dayOf(d.expiresAt) })),
    plans: plans.map((p) => ({ id: p.id, code: p.code, name: p.name, description: p.description })),
    routines: routines.map((r) => ({
      id: r.id, planId: r.planId, code: r.code, name: r.name, sequence: r.sequence, intervalDistance: r.intervalDistance, intervalDays: r.intervalDays, includes: r.includes,
      tasks: routineTasks.filter((t) => t.routineId === r.id).sort((a, b) => a.sequence - b.sequence).map((t) => t.description), estimatedHours: n(r.estimatedHours),
      generateAtPct: n(r.generateAtPct), tolerancePct: n(r.tolerancePct), upcomingAtPct: null,
    })),
    pm_schedules: schedules.map((s) => ({
      id: s.id, vehicleId: s.vehicleId, routineId: s.routineId, lastDoneAt: iso(s.lastDoneAt), lastDoneMeter: s.lastDoneMeter, baselineEstimated: s.baselineEstimated, nextDueMeter: s.nextDueMeter,
      nextDueDate: iso(s.nextDueDate), projectedDueDate: iso(s.projectedDueDate), pctConsumed: n(s.pctConsumed), status: s.status, openWorkOrderId: s.openWorkOrderId, computedAt: iso(s.computedAt),
    })),
    work_requests: requests.map((r) => ({
      id: r.id, number: r.number, vehicleId: r.vehicleId, source: r.source, description: r.description, systemCode: r.systemCode, canOperate: r.canOperate, consequence: r.consequence, priority: r.priority,
      status: r.status, odometer: r.odometer, workOrderId: r.workOrderId, reportedBy: r.reportedById, reportedAt: iso(r.reportedAt), reviewedBy: r.reviewedById, reviewedAt: iso(r.reviewedAt),
      rejectionReason: r.rejectionReason, photos: [] as string[], // las fotos quedan en el servidor anterior
    })),
    work_orders: orders.map((o) => ({
      id: o.id, number: o.number, vehicleId: o.vehicleId, siteId: o.siteId, type: o.type, priority: o.priority, status: o.status, origin: o.origin, description: o.description, pmRoutineId: o.pmRoutineId,
      odometerIn: o.odometerIn, plannedStart: iso(o.plannedStart), actualStart: iso(o.actualStart), actualEnd: iso(o.actualEnd), closedAt: iso(o.closedAt),
      laborCost: n(o.laborCost), partsCost: n(o.partsCost), externalCost: n(o.externalCost), totalCost: n(o.totalCost), supplier: o.supplier?.name ?? null, invoice: null, completionNotes: o.completionNotes,
      failures: failures.filter((f) => f.workOrderId === o.id).map((f) => ({ componentCode: f.componentCode, failureMode: f.failureMode, cause: f.cause, action: f.action })),
      tasks: tasks.filter((t) => t.workOrderId === o.id).sort((a, b) => a.sequence - b.sequence).map((t) => ({ description: t.description, done: t.status !== 'pending' })),
      isHistorical: o.isHistorical, isRework: o.isRework, cancelReason: o.cancelReason, createdBy: o.createdById, createdAt: iso(o.createdAt),
    })),
    wo_events: events.map((e) => ({ id: e.id, workOrderId: e.workOrderId, action: e.action, fromStatus: e.fromStatus, toStatus: e.toStatus, comment: e.comment, userId: e.userId, at: iso(e.createdAt) })),
    checklist_items: [...byText.values()].map((i) => ({
      id: i.id, sequence: i.sequence, text: i.text, componentCode: i.componentCode, isCritical: i.isCritical, requiresPhotoOnFail: i.requiresPhotoOnFail,
      onlyTypes: i.types.size === allTypes.size ? null : [...i.types], excludedTypes: null,
    })),
    inspections: inspections.map((i) => ({
      id: i.id, vehicleId: i.vehicleId, userId: i.userId, driverId: i.driverId, performedAt: iso(i.performedAt), odometer: i.odometer, result: i.result, signatureName: i.signatureName, durationSeconds: i.durationSeconds,
      results: results.filter((r) => r.inspectionId === i.id).map((r) => ({ itemId: itemAlias.get(r.itemId), answer: r.answer, comment: r.comment, photos: [] as string[], workRequestId: r.workRequestId, alreadyReported: r.alreadyReported })),
    })),
    suppliers: suppliers.map((s) => ({ id: s.id, name: s.name, city: (s as { city?: string | null }).city ?? null, active: s.active })),
    counters: counters.map((c) => ({ key: `${c.series}-${c.year}`, value: c.value })),
    notifications: notifications.filter((x) => x.userId).map((x) => ({ id: x.id, userId: x.userId, kind: x.kind, title: x.title, body: x.body, link: null, sentAt: iso(x.sentAt), error: x.error, dedupeKey: x.dedupeKey, createdAt: iso(x.createdAt) })),
    telematics_imports: telematics.map((t) => ({ id: t.id, source: t.source, messageId: t.messageId, receivedAt: iso(t.receivedAt), filename: t.filename, status: t.status, summary: t.summary })),
  };

  writeFileSync(out, JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), tables }));
  console.log(`Migración escrita en ${out}`);
  for (const [t, rows] of Object.entries(tables)) console.log(`  ${t.padEnd(20)} ${rows.length}`);
  console.log(`  (fotos no migradas: ${photosOf(() => true)})`);
  console.log('Este archivo contiene datos de la empresa: no lo suba al repositorio ni lo comparta.');
}

main().finally(() => prisma.$disconnect());
