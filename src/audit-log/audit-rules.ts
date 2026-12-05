/**
 * Qué registra el interceptor de auditoría y qué oculta (auditoría 3.2).
 * Funciones puras, para probarlas sin levantar la app.
 *
 * Las acciones de negocio con motivo (reaperturas, cambios de plan, ajustes)
 * las siguen registrando los servicios con `AuditLogService.registrar`; esto
 * agrega el rastro de **todas** las escrituras y de las lecturas sensibles.
 */

export const HTTP_AUDIT = {
  CREATE: 'http.create',
  UPDATE: 'http.update',
  DELETE: 'http.delete',
  READ: 'http.read',
  EXPORT: 'http.export',
} as const;

export type HttpAuditAction = (typeof HTTP_AUDIT)[keyof typeof HTTP_AUDIT];

const WRITE_ACTION: Record<string, HttpAuditAction> = {
  POST: HTTP_AUDIT.CREATE,
  PUT: HTTP_AUDIT.UPDATE,
  PATCH: HTTP_AUDIT.UPDATE,
  DELETE: HTTP_AUDIT.DELETE,
};

/**
 * Recursos con datos personales sensibles: legajos y movimientos de RRHH,
 * certificaciones (psicofísico = dato de salud) y documentos de choferes. Se
 * registra la lectura de un registro (GET con id); los listados no, serían
 * cada carga de pantalla.
 */
const SENSITIVE_READ_ENTITIES = new Set([
  'hr/employees',
  'hr/movements',
  'hr/certifications',
  'documents',
  'drivers',
]);

/** Descargas de archivos y URLs firmadas: se registran en cualquier recurso. */
const DOWNLOAD_SEGMENTS = new Set(['url', 'file', 'pdf']);

/** Exportaciones a planilla y la descarga completa (Mis datos). */
const EXPORT_SEGMENTS = new Set(['export']);
const EXPORT_ENTITIES = new Set(['data-export']);

/**
 * Lo que nunca se registra: los avisos de Mercado Pago (quedan en
 * `mp_webhook_events`), las preferencias de pantalla y las notificaciones
 * leídas, que son ruido. El login y el alta tampoco: un intento fallido no
 * cambia nada y uno correcto ya deja `lastConnection`.
 */
const SKIPPED_ENTITIES = new Set(['webhooks', 'push', 'audit-log']);
const SKIPPED_ROUTES: ((segments: string[]) => boolean)[] = [
  ([e, a]) =>
    e === 'auth' &&
    ['change-dark', 'login', 'verify-email', 'resend-verification', 'forgot-password'].includes(a),
  ([e]) => e === 'notifications',
  ([e, a]) => e === 'onboarding' && a === 'hide',
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ruta sin el prefijo global ni la query, partida por `/`. */
export function routeSegments(url: string): string[] {
  const path = url
    .split('?')[0]
    .replace(/^\/?api\/v1\/?/, '')
    .replace(/^\/+|\/+$/g, '');
  return path ? path.split('/') : [];
}

/** Recurso: el primer segmento, o los dos primeros en los que van anidados (hr/…). */
export function entityOf(segments: string[]): string {
  if (['hr', 'superadmin', 'billing'].includes(segments[0]) && segments[1] && !UUID.test(segments[1])) {
    return `${segments[0]}/${segments[1]}`;
  }
  return segments[0] ?? '';
}

export function firstId(segments: string[]): string | null {
  return segments.find((s) => UUID.test(s)) ?? null;
}

/** La acción a registrar para la request, o null si no se registra. */
export function auditActionFor(method: string, segments: string[]): HttpAuditAction | null {
  if (!segments.length) return null;
  if (SKIPPED_ENTITIES.has(segments[0]) || SKIPPED_ROUTES.some((skip) => skip(segments))) {
    return null;
  }

  if (WRITE_ACTION[method]) return WRITE_ACTION[method];
  if (method !== 'GET') return null;

  const last = segments[segments.length - 1];
  if (EXPORT_SEGMENTS.has(last) || EXPORT_ENTITIES.has(segments[0])) return HTTP_AUDIT.EXPORT;
  if (DOWNLOAD_SEGMENTS.has(last)) return HTTP_AUDIT.READ;
  if (SENSITIVE_READ_ENTITIES.has(entityOf(segments)) && firstId(segments)) return HTTP_AUDIT.READ;
  return null;
}

/**
 * Campos que nunca se guardan, en ninguna ruta: una contraseña o un token en
 * claro convierten el registro en un padrón de credenciales.
 */
const ALWAYS_REDACTED = new Set([
  'password',
  'passwordNew',
  'newPassword',
  'passwordCurrent',
  'adminPassword',
  'token',
  'mfaToken',
  'accessToken',
  'refreshToken',
  'recaptchaToken',
  'secret',
  'code',
]);

export const REDACTED = '[oculto]';

/** Tope del body guardado: el registro es un rastro, no una copia de los datos. */
export const MAX_BODY_CHARS = 4000;

/** Copia del body con los campos sensibles reemplazados, a cualquier profundidad. */
export function redactAuditBody(body: unknown): unknown {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, v]) => [
        key,
        ALWAYS_REDACTED.has(key) ? REDACTED : walk(v),
      ]),
    );
  };
  return walk(body);
}
