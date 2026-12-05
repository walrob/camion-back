import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Seguridad de cuentas (auditoría, fase 1 y 3.8).
 *
 * - `tokenVersion`: versión de las sesiones. Va en cada token y el AuthGuard la
 *   compara; subirla corta todas las sesiones abiertas.
 * - `failedLoginCount` / `loginLockedUntil`: bloqueo progresivo por cuenta.
 * - `mustChangePassword`: contraseña temporal puesta por un administrador.
 * - `totp*`: verificación en dos pasos.
 */
export class SecurityHardening1788700000000 implements MigrationInterface {
  name = 'SecurityHardening1788700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE `user` ' +
        'ADD `tokenVersion` int NOT NULL DEFAULT 0, ' +
        'ADD `failedLoginCount` int NOT NULL DEFAULT 0, ' +
        'ADD `loginLockedUntil` timestamp NULL, ' +
        'ADD `mustChangePassword` tinyint NOT NULL DEFAULT 0, ' +
        'ADD `totpSecret` varchar(255) NULL, ' +
        'ADD `totpEnabledAt` timestamp NULL, ' +
        'ADD `totpLastStep` int NULL, ' +
        'ADD `totpRecoveryCodes` text NULL',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE `user` ' +
        'DROP COLUMN `totpRecoveryCodes`, ' +
        'DROP COLUMN `totpLastStep`, ' +
        'DROP COLUMN `totpEnabledAt`, ' +
        'DROP COLUMN `totpSecret`, ' +
        'DROP COLUMN `mustChangePassword`, ' +
        'DROP COLUMN `loginLockedUntil`, ' +
        'DROP COLUMN `failedLoginCount`, ' +
        'DROP COLUMN `tokenVersion`',
    );
  }
}
