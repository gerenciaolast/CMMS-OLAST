/**
 * Esquema de la base de datos del CMMS en Google Sheets: una pestaña por tabla, una fila por registro.
 * Los nombres y estados son los mismos del CMMS original (docs/04) para que la migración sea directa.
 * Fechas: texto ISO 8601. Campos JSON: texto JSON en la celda.
 */
import type { VehicleStatus, WorkOrderStatus } from '@cmms/shared';

export interface TableDef { columns: string[]; json?: string[]; key?: string }

export const TABLES = {
  settings: { columns: ['key', 'value'], key: 'key' },
  sites: { columns: ['id', 'code', 'name', 'city', 'active'] },
  users: { columns: ['id', 'username', 'fullName', 'email', 'role', 'siteIds', 'passwordHash', 'salt', 'mustChangePassword', 'active', 'failedLogins', 'lockedUntil', 'lastLoginAt', 'createdAt'], json: ['siteIds'] },
  sessions: { columns: ['id', 'tokenHash', 'userId', 'expiresAt', 'createdAt'] },
  vehicle_types: { columns: ['code', 'name', 'maxDailyUsage'], key: 'code' },
  vehicle_models: { columns: ['id', 'make', 'model', 'typeCode'] },
  vehicles: {
    columns: ['id', 'plate', 'siteId', 'modelId', 'status', 'statusReason', 'year', 'vin', 'engineNumber', 'color', 'serviceType', 'ownership', 'titleHolder', 'loadCapacityKg', 'criticality', 'criticalityScore', 'currentOdometer', 'lastReadingAt', 'maintenancePlanId', 'attributes', 'notes', 'retiredAt', 'createdAt', 'updatedAt'],
    json: ['criticalityScore', 'attributes'],
  },
  status_log: { columns: ['id', 'vehicleId', 'status', 'reason', 'startedAt', 'endedAt', 'workOrderId', 'userId', 'source'] },
  readings: { columns: ['id', 'vehicleId', 'value', 'readAt', 'source', 'isFlagged', 'flagReason', 'userId', 'createdAt'] },
  drivers: { columns: ['id', 'fullName', 'documentId', 'phone', 'licenseCategory', 'licenseExpiry', 'siteId', 'userId', 'active'] },
  vehicle_drivers: { columns: ['id', 'vehicleId', 'driverId', 'isPrimary'] },
  document_types: { columns: ['code', 'name', 'isBlocking', 'alertDays'], json: ['alertDays'], key: 'code' },
  vehicle_documents: { columns: ['id', 'vehicleId', 'typeCode', 'number', 'issuer', 'issuedAt', 'expiresAt'] },
  plans: { columns: ['id', 'code', 'name', 'description'] },
  routines: { columns: ['id', 'planId', 'code', 'name', 'sequence', 'intervalDistance', 'intervalDays', 'includes', 'tasks', 'estimatedHours', 'upcomingAtPct', 'generateAtPct', 'tolerancePct'], json: ['includes', 'tasks'] },
  pm_schedules: { columns: ['id', 'vehicleId', 'routineId', 'lastDoneAt', 'lastDoneMeter', 'baselineEstimated', 'nextDueMeter', 'nextDueDate', 'projectedDueDate', 'pctConsumed', 'status', 'openWorkOrderId', 'computedAt'] },
  work_requests: {
    columns: ['id', 'number', 'vehicleId', 'source', 'description', 'systemCode', 'canOperate', 'consequence', 'priority', 'status', 'odometer', 'workOrderId', 'reportedBy', 'reportedAt', 'reviewedBy', 'reviewedAt', 'rejectionReason', 'photos'],
    json: ['photos'],
  },
  work_orders: {
    columns: ['id', 'number', 'vehicleId', 'siteId', 'type', 'priority', 'status', 'origin', 'description', 'pmRoutineId', 'odometerIn', 'plannedStart', 'actualStart', 'actualEnd', 'closedAt', 'laborCost', 'partsCost', 'externalCost', 'totalCost', 'supplier', 'invoice', 'completionNotes', 'failures', 'tasks', 'isHistorical', 'isRework', 'cancelReason', 'createdBy', 'createdAt'],
    json: ['failures', 'tasks'],
  },
  wo_events: { columns: ['id', 'workOrderId', 'action', 'fromStatus', 'toStatus', 'comment', 'userId', 'at'] },
  checklist_items: { columns: ['id', 'sequence', 'text', 'componentCode', 'isCritical', 'requiresPhotoOnFail', 'onlyTypes', 'excludedTypes'], json: ['onlyTypes', 'excludedTypes'] },
  inspections: { columns: ['id', 'vehicleId', 'userId', 'driverId', 'performedAt', 'odometer', 'result', 'signatureName', 'durationSeconds', 'results'], json: ['results'] },
  component_codes: { columns: ['code', 'name', 'level', 'parent'], key: 'code' },
  priorities: { columns: ['code', 'name', 'responseHours', 'resolutionHours'], key: 'code' },
  failure_modes: { columns: ['code', 'name'], key: 'code' },
  failure_causes: { columns: ['code', 'name'], key: 'code' },
  repair_actions: { columns: ['code', 'name'], key: 'code' },
  suppliers: { columns: ['id', 'name', 'city', 'active'] },
  counters: { columns: ['key', 'value'], key: 'key' },
  notifications: { columns: ['id', 'userId', 'kind', 'title', 'body', 'link', 'sentAt', 'error', 'dedupeKey', 'createdAt'] },
  telematics_imports: { columns: ['id', 'source', 'messageId', 'receivedAt', 'filename', 'status', 'summary'], json: ['summary'] },
  site_log: { columns: ['id', 'vehicleId', 'siteId', 'startedAt', 'endedAt', 'reason', 'userId'] },
  availability_marks: { columns: ['id', 'vehicleId', 'day', 'mark', 'source', 'note', 'userId', 'at'] },
  audit: { columns: ['id', 'at', 'userId', 'action', 'entity', 'entityId', 'detail'], json: ['detail'] },
} satisfies Record<string, TableDef>;

export type Table = keyof typeof TABLES;
export const keyOf = (t: Table) => (TABLES[t] as TableDef).key ?? 'id';

/** Columnas numéricas y booleanas (en la hoja todo se guarda como texto plano para que Sheets no lo reinterprete). */
export const NUMERIC = new Set(['maxDailyUsage', 'year', 'loadCapacityKg', 'currentOdometer', 'value', 'sequence', 'intervalDistance', 'intervalDays', 'estimatedHours', 'upcomingAtPct', 'generateAtPct', 'tolerancePct', 'lastDoneMeter', 'nextDueMeter', 'pctConsumed', 'odometer', 'odometerIn', 'laborCost', 'partsCost', 'externalCost', 'totalCost', 'level', 'responseHours', 'resolutionHours', 'failedLogins', 'durationSeconds']);
export const BOOLEAN = new Set(['active', 'mustChangePassword', 'isFlagged', 'isPrimary', 'isBlocking', 'baselineEstimated', 'isHistorical', 'isRework', 'isCritical', 'requiresPhotoOnFail']);
/** Tablas sin conversión de tipos (valores libres). */
export const UNTYPED = new Set<Table>(['settings']);

// ───── Tipos de fila (los que usan los servicios) ─────
export interface Site { id: string; code: string; name: string; city: string | null; active: boolean }
export interface User {
  id: string; username: string; fullName: string; email: string | null; role: string; siteIds: string[] | null;
  passwordHash: string; salt: string; mustChangePassword: boolean; active: boolean; failedLogins: number; lockedUntil: string | null; lastLoginAt: string | null; createdAt: string;
}
export interface Session { id: string; tokenHash: string; userId: string; expiresAt: string; createdAt: string }
export interface VehicleType { code: string; name: string; maxDailyUsage: number }
export interface VehicleModel { id: string; make: string; model: string; typeCode: string }
export interface Vehicle {
  id: string; plate: string; siteId: string; modelId: string; status: VehicleStatus; statusReason: string | null; year: number | null; vin: string | null; engineNumber: string | null;
  color: string | null; serviceType: string | null; ownership: string; titleHolder: string | null; loadCapacityKg: number | null; criticality: 'A' | 'B' | 'C' | null;
  criticalityScore: Record<string, number> | null; currentOdometer: number | null; lastReadingAt: string | null; maintenancePlanId: string | null;
  attributes: Record<string, unknown>; notes: string | null; retiredAt: string | null; createdAt: string; updatedAt: string;
}
export interface StatusLog { id: string; vehicleId: string; status: VehicleStatus; reason: string | null; startedAt: string; endedAt: string | null; workOrderId: string | null; userId: string | null; source: string }
export interface Reading { id: string; vehicleId: string; value: number; readAt: string; source: string; isFlagged: boolean; flagReason: string | null; userId: string | null; createdAt: string }
export interface Driver { id: string; fullName: string; documentId: string | null; phone: string | null; licenseCategory: string | null; licenseExpiry: string | null; siteId: string | null; userId: string | null; active: boolean }
export interface VehicleDriver { id: string; vehicleId: string; driverId: string; isPrimary: boolean }
export interface DocumentType { code: string; name: string; isBlocking: boolean; alertDays: number[] }
export interface VehicleDocument { id: string; vehicleId: string; typeCode: string; number: string | null; issuer: string | null; issuedAt: string | null; expiresAt: string | null }
export interface Plan { id: string; code: string; name: string; description: string | null }
export interface Routine { id: string; planId: string; code: string; name: string; sequence: number; intervalDistance: number | null; intervalDays: number | null; includes: string[]; tasks: string[]; estimatedHours: number | null;
  /** Umbrales (fracción): alarma «próximo», generación de la OT y tolerancia antes de «vencido». Vacío = 80 % / 90 % / 10 %. */
  upcomingAtPct?: number | null; generateAtPct?: number | null; tolerancePct?: number | null }
export interface PmSchedule {
  id: string; vehicleId: string; routineId: string; lastDoneAt: string; lastDoneMeter: number; baselineEstimated: boolean; nextDueMeter: number | null; nextDueDate: string | null;
  projectedDueDate: string | null; pctConsumed: number; status: string; openWorkOrderId: string | null; computedAt: string | null;
}
export interface WorkRequest {
  id: string; number: string; vehicleId: string; source: string; description: string; systemCode: string | null; canOperate: 'yes' | 'restricted' | 'no'; consequence: string | null;
  priority: string | null; status: 'new' | 'in_review' | 'approved' | 'rejected' | 'merged'; odometer: number | null; workOrderId: string | null; reportedBy: string | null; reportedAt: string;
  reviewedBy: string | null; reviewedAt: string | null; rejectionReason: string | null; photos: string[];
}
export interface WorkOrder {
  id: string; number: string; vehicleId: string; siteId: string; type: string; priority: string; status: WorkOrderStatus; origin: string; description: string; pmRoutineId: string | null;
  odometerIn: number | null; plannedStart: string | null; actualStart: string | null; actualEnd: string | null; closedAt: string | null; laborCost: number; partsCost: number; externalCost: number;
  totalCost: number; supplier: string | null; invoice: string | null; completionNotes: string | null; failures: { componentCode: string; failureMode?: string | null; cause?: string | null; action?: string | null }[];
  tasks: { description: string; done: boolean }[]; isHistorical: boolean; isRework: boolean; cancelReason: string | null; createdBy: string | null; createdAt: string;
}
export interface WoEvent { id: string; workOrderId: string; action: string; fromStatus: string | null; toStatus: string | null; comment: string | null; userId: string | null; at: string }
export interface ChecklistItem { id: string; sequence: number; text: string; componentCode: string | null; isCritical: boolean; requiresPhotoOnFail: boolean; onlyTypes: string[] | null; excludedTypes: string[] | null }
export interface InspectionResultRow { itemId: string; answer: 'ok' | 'defect' | 'na'; comment: string | null; photos: string[]; workRequestId: string | null; alreadyReported: boolean }
export interface Inspection { id: string; vehicleId: string; userId: string; driverId: string | null; performedAt: string; odometer: number; result: 'fit' | 'fit_with_observations' | 'unfit'; signatureName: string; durationSeconds: number | null; results: InspectionResultRow[] }
export interface Notification { id: string; userId: string; kind: string; title: string; body: string; link: string | null; sentAt: string | null; error: string | null; dedupeKey: string | null; createdAt: string }
export interface TelematicsImport { id: string; source: string; messageId: string | null; receivedAt: string; filename: string | null; status: string; summary: Record<string, unknown> }
export interface AvailabilityMark { id: string; vehicleId: string; day: string; mark: string; source: 'manual' | 'cuadro'; note: string | null; userId: string | null; at: string }
export interface SiteLog { id: string; vehicleId: string; siteId: string; startedAt: string; endedAt: string | null; reason: string | null; userId: string | null }
