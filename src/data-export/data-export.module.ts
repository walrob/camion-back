import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from 'src/auth/auth.module';
import { NotificationsModule } from 'src/notifications/notifications.module';
import { SettlementsModule } from 'src/settlements/settlements.module';
import { MaintenanceModule } from 'src/maintenance/maintenance.module';
import { StorageModule } from 'src/common/storage/storage.module';
import { UsersModule } from 'src/users/users.module';
import { DataExportController } from './data-export.controller';
import { DataExportService } from './data-export.service';

@Module({
  imports: [
    forwardRef(() => AuthModule),
    forwardRef(() => NotificationsModule),
    SettlementsModule,
    MaintenanceModule,
    StorageModule,
    UsersModule,
  ],
  controllers: [DataExportController],
  providers: [DataExportService],
})
export class DataExportModule {}
