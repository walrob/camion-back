import { forwardRef, Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLog } from './entities/audit-log.entity';
import { AuditLogService } from './audit-log.service';
import { AuditLogController } from './audit-log.controller';
import { AuditLogInterceptor } from './audit-log.interceptor';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuthModule } from 'src/auth/auth.module';

/**
 * Auditoría transversal.
 *
 * Es `@Global()` porque lo usan facturación, empresas y superadmin: registrar
 * una acción no puede depender de que cada módulo se acuerde de importar esto.
 *
 * `AuditLog` va por `TypeOrmModule` y no por `TenantTypeOrmModule` porque debe
 * poder guardar filas sin empresa (acciones globales del superadmin) y leer de
 * forma transversal; el filtrado lo hace el servicio de forma explícita.
 */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AuditLog]), forwardRef(() => AuthModule)],
  controllers: [AuditLogController],
  // El interceptor registra todas las escrituras y las lecturas sensibles
  // (auditoría 3.2).
  providers: [AuditLogService, { provide: APP_INTERCEPTOR, useClass: AuditLogInterceptor }],
  exports: [AuditLogService],
})
export class AuditLogModule {}
