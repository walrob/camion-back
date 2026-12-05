import { DataSource, DataSourceOptions } from 'typeorm';
import { dataSourceOptions } from 'src/database/data-source';
import { EXCLUDED_TABLES, exportTables, SENSITIVE_COLUMN } from './data-export.specs';

/**
 * Qué tablas salen en "Mis datos" (auditoría 3.4). Una tabla nueva con
 * `companyId` sale sola: este test obliga a decidir a propósito si va o no
 * (si no va, a EXCLUDED_TABLES).
 */
describe('Mis datos: tablas exportadas', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource({
      ...dataSourceOptions,
      database: (dataSourceOptions as { database?: string }).database || 'metadata_only',
    } as DataSourceOptions);
    await (dataSource as any).buildMetadatas();
    expect(dataSource.entityMetadatas.length).toBeGreaterThan(20);
  }, 30000);

  it('exporta las tablas de la flota y ninguna excluida', () => {
    const tables = exportTables(dataSource).map((t) => t.table);
    for (const t of tables) expect(EXCLUDED_TABLES.has(t)).toBe(false);
    expect([...tables].sort()).toEqual([
      'alert_rule_configs',
      'alerts',
      'attachments',
      'catalog_items',
      'certifications',
      'checklist_companions',
      'checklist_items',
      'checklist_template_items',
      'checklist_templates',
      'checklists',
      'company_currencies',
      'company_settings',
      'documents',
      'drivers',
      'employees',
      'employment_movements',
      'exchange_rates',
      'fleets',
      'fuel_records',
      'incident_events',
      'incidents',
      'maintenance_orders',
      'maintenance_plans',
      'messages',
      'oea_inspection_items',
      'oea_inspections',
      'oea_template_items',
      'settlements',
      'trailers',
      'trip_log_entries',
      'trips',
      'truck_assignments',
      'trucks',
    ]);
  });

  it('ninguna columna sensible sale', () => {
    for (const t of exportTables(dataSource)) {
      for (const c of t.columns) expect(SENSITIVE_COLUMN.test(c.name)).toBe(false);
      expect(t.columns.map((c) => c.name)).not.toContain('companyId');
    }
  });
});
