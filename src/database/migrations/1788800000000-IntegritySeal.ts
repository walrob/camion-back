import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sello de integridad de las planillas firmadas (auditoría 3.3): SHA-256 de lo
 * firmado y la versión de la fórmula (ver seal.util). Las ya firmadas se sellan
 * al arrancar la app (onApplicationBootstrap de cada servicio).
 */
export class IntegritySeal1788800000000 implements MigrationInterface {
  name = 'IntegritySeal1788800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const tabla of ['checklists', 'oea_inspections']) {
      await queryRunner.query(
        'ALTER TABLE `' + tabla + '` ADD `contentHash` varchar(64) NULL, ADD `hashVersion` int NULL',
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const tabla of ['checklists', 'oea_inspections']) {
      await queryRunner.query(
        'ALTER TABLE `' + tabla + '` DROP COLUMN `hashVersion`, DROP COLUMN `contentHash`',
      );
    }
  }
}
