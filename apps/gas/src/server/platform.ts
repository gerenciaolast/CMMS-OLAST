/**
 * Servicios de la plataforma. En Google los presta Apps Script (gas-platform.ts); en las pruebas, Node.js.
 * Así toda la lógica del CMMS se prueba fuera de Google.
 */
export interface Platform {
  now(): Date;
  uuid(): string;
  /** Token aleatorio para sesiones (hex). */
  randomToken(): string;
  sha256Hex(text: string): string;
  /** HMAC-SHA256 sobre bytes (base de PBKDF2 para las claves). */
  hmacSha256(key: number[], message: number[]): number[];
  timeZone: string;
  /** Día local AAAA-MM-DD y hora local HH:MM en la zona de la organización. */
  localDay(d: Date): string;
  localTime(d: Date): string;
  /** Envía un correo; devuelve null o el mensaje de error. */
  sendMail(to: string[], subject: string, body: string): string | null;
  /** Guarda una foto (base64) y devuelve su identificador. */
  saveImage(name: string, mimeType: string, base64: string): string;
  /** Foto como data URL para mostrarla (o null si no existe). */
  imageDataUrl(id: string): string | null;
}

export class AppError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400, public readonly details?: unknown) {
    super(message);
  }
}

// ───── Utilidades de bytes y fechas locales ─────

/** UTF-8 sin TextEncoder (Apps Script no lo tiene). */
export const utf8 = (s: string): number[] => {
  const bin = unescape(encodeURIComponent(s));
  const out: number[] = [];
  for (let i = 0; i < bin.length; i++) out.push(bin.charCodeAt(i));
  return out;
};
export const hex = (bytes: number[]): string => bytes.map((b) => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');

/** PBKDF2-HMAC-SHA256 (RFC 8018) con 1 bloque de salida (32 bytes). */
export function pbkdf2(p: Platform, password: string, salt: string, iterations: number): string {
  const key = utf8(password);
  let u = p.hmacSha256(key, [...utf8(salt), 0, 0, 0, 1]);
  const out = u.map((b) => (b + 256) % 256);
  for (let i = 1; i < iterations; i++) {
    u = p.hmacSha256(key, u);
    for (let j = 0; j < out.length; j++) out[j]! ^= (u[j]! + 256) % 256;
  }
  return hex(out);
}
