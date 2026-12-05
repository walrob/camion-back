import { DataSource, EntityMetadata } from 'typeorm';

/** Versión del formato del ZIP; subirla si cambian archivos o columnas. */
export const EXPORT_FORMAT_VERSION = '1.0';

/**
 * Tablas con `companyId` que no se exportan (auditoría 3.4): credenciales y
 * accesos, registros internos de CamioNex y la facturación de CamioNex a la
 * empresa. No son datos de la flota. El equipo y la empresa salen aparte, con
 * columnas elegidas.
 *
 * Una tabla nueva con `companyId` sale sola en la exportación: si no tiene que
 * salir, va acá.
 */
export const EXCLUDED_TABLES = new Set([
  'audit_logs', // puede tener IPs y datos de ingreso: no sale nunca
  'user', // sale como "equipo"
  'companies', // sale como "empresa"
  'invites', // cada invitación es un acceso
  'device_tokens',
  'email_log',
  'company_sequences',
  'mp_webhook_events',
  'subscriptions',
  'payments',
  'addons',
  'company_addons',
  'company_plan_updates',
  'vehicle_billing_snapshots',
  'plans',
]);

/** Columnas que nunca se exportan, en cualquier tabla. */
export const EXCLUDED_COLUMNS = new Set(['companyId', 'deletedAt', 'deletedBy']);

/**
 * Tokens, contraseñas, secretos y claves internas de archivos en S3: se
 * descartan por nombre. `key` a secas NO entra: en CamioNex es la clave de
 * negocio de un ítem de checklist o de un catálogo, y es dato.
 */
export const SENSITIVE_COLUMN =
  /token|password|secret|hash|totp|recovery|s3key|filekey|pdfkey|photokey|signaturekey|invoicekey|preapproval/i;

/** Nombres en castellano de los archivos; el resto usa el nombre de la tabla. */
const FILE_NAMES: Record<string, string> = {
  alert_rule_configs: 'alertas_reglas',
  alerts: 'alertas',
  attachments: 'adjuntos',
  catalog_items: 'catalogos',
  certifications: 'rrhh_certificaciones',
  checklist_companions: 'checklists_acompanantes',
  checklist_items: 'checklists_items',
  checklist_template_items: 'checklists_plantillas_items',
  checklist_templates: 'checklists_plantillas',
  checklists: 'checklists',
  company_currencies: 'monedas',
  company_settings: 'configuracion',
  documents: 'documentos',
  drivers: 'choferes',
  employees: 'rrhh_legajos',
  employment_movements: 'rrhh_movimientos',
  exchange_rates: 'cotizaciones',
  fleets: 'flotas',
  fuel_records: 'combustible',
  incident_events: 'incidentes_eventos',
  incidents: 'incidentes',
  maintenance_orders: 'mantenimiento_ordenes',
  maintenance_plans: 'mantenimiento_planes',
  messages: 'mensajes',
  oea_inspection_items: 'oea_items',
  oea_inspections: 'oea',
  oea_template_items: 'oea_plantilla_items',
  settlements: 'liquidaciones',
  trailers: 'acoplados',
  trip_log_entries: 'bitacora',
  trips: 'viajes',
  truck_assignments: 'rrhh_asignaciones',
  trucks: 'camiones',
};

/** Una tabla a exportar, ya resuelta a SQL. `where` usa un único `?` (la empresa). */
export interface ExportTable {
  file: string;
  table: string;
  columns: { name: string; boolean: boolean }[];
  where: string;
  orderBy: string[];
}

const q = (name: string) => `\`${name}\``;
const hasColumn = (m: EntityMetadata, name: string) =>
  m.columns.some((c) => c.databaseName === name);

const exportableColumns = (m: EntityMetadata) =>
  m.columns
    .filter((c) => !EXCLUDED_COLUMNS.has(c.databaseName) && !SENSITIVE_COLUMN.test(c.databaseName))
    .map((c) => ({
      name: c.databaseName,
      boolean: c.type === Boolean || c.type === 'boolean' || c.type === 'bool',
    }));

const orderColumns = (m: EntityMetadata) =>
  ['createdAt', 'id'].filter((c) => hasColumn(m, c)).length
    ? ['createdAt', 'id'].filter((c) => hasColumn(m, c))
    : m.primaryColumns.map((c) => c.databaseName);

/**
 * Las tablas de la empresa: todas las que tienen `companyId` (menos las
 * excluidas) y las tablas intermedias de relaciones muchos a muchos cuyo dueño
 * es de la empresa (por ejemplo, telas de un producto).
 */
export function exportTables(dataSource: DataSource): ExportTable[] {
  const tables: ExportTable[] = [];
  const seen = new Set<string>();

  for (const m of dataSource.entityMetadatas) {
    if (seen.has(m.tableName) || EXCLUDED_TABLES.has(m.tableName)) continue;

    if (m.isJunction) {
      const ownerFk = m.foreignKeys[0];
      const owner = ownerFk?.referencedEntityMetadata;
      if (!owner || !hasColumn(owner, 'companyId') || EXCLUDED_TABLES.has(owner.tableName)) {
        continue;
      }
      seen.add(m.tableName);
      const fkColumn = ownerFk.columns[0].databaseName;
      const ownerId = ownerFk.referencedColumns[0].databaseName;
      tables.push({
        file: FILE_NAMES[m.tableName] ?? m.tableName,
        table: m.tableName,
        columns: exportableColumns(m),
        where:
          `t.${q(fkColumn)} IN (SELECT o.${q(ownerId)} FROM ${q(owner.tableName)} o ` +
          `WHERE o.${q('companyId')} = ?${hasColumn(owner, 'deletedAt') ? ` AND o.${q('deletedAt')} IS NULL` : ''})`,
        orderBy: m.columns.map((c) => c.databaseName),
      });
      continue;
    }

    if (!hasColumn(m, 'companyId')) continue;
    seen.add(m.tableName);
    tables.push({
      file: FILE_NAMES[m.tableName] ?? m.tableName,
      table: m.tableName,
      columns: exportableColumns(m),
      where:
        `t.${q('companyId')} = ?` +
        (hasColumn(m, 'deletedAt') ? ` AND t.${q('deletedAt')} IS NULL` : ''),
      orderBy: orderColumns(m),
    });
  }

  return tables.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

export function selectSql(t: ExportTable): string {
  const cols = t.columns.map((c) => `t.${q(c.name)}`).join(', ');
  const order = t.orderBy.map((c) => `t.${q(c)}`).join(', ');
  return `SELECT ${cols} FROM ${q(t.table)} t WHERE ${t.where} ORDER BY ${order}`;
}

// ── Celdas ───────────────────────────────────────────────────────────────────

/** Valor de celda: fechas como Date, JSON como texto, booleanos como sí/no. */
export function cellValue(
  value: unknown,
  boolean = false,
): string | number | boolean | Date | null {
  if (value === null || value === undefined) return null;
  if (boolean) return value === true || value === 1 || value === '1';
  if (value instanceof Date) return value;
  if (Buffer.isBuffer(value)) return value.toString('hex');
  if (typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') return value.toString();
  return null;
}

const NUMERIC = /^-?\d+(\.\d+)?$/;

/**
 * Texto para CSV. Una celda que empieza con =, +, -, @ (o tab/retorno) la
 * interpreta Excel como fórmula: se antepone una comilla, salvo los números
 * negativos, que son datos (los decimales de MySQL llegan como texto).
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const cell = cellValue(value);
  if (cell === null) return '';
  let text = cell instanceof Date ? cell.toISOString() : String(cell);
  if (/^[=+\-@\t\r]/.test(text) && !NUMERIC.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Nombre seguro para una ruta dentro del ZIP. */
export function safeName(name: string, fallback = 'archivo'): string {
  const clean = name
    // Separadores de ruta, caracteres que Windows no admite y de control.
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '-')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return clean || fallback;
}
