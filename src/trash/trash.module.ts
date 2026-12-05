import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from 'src/auth/auth.module';
import { PlansModule } from 'src/plans/plans.module';
import { TrashController } from './trash.controller';
import { TrashService } from './trash.service';

@Module({
  imports: [forwardRef(() => AuthModule), PlansModule],
  controllers: [TrashController],
  providers: [TrashService],
})
export class TrashModule {}
