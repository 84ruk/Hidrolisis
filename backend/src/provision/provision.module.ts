import { Module } from '@nestjs/common';
import { ProvisionController } from './provision.controller';
import { ProvisionService } from './provision.service';
import { DevicesModule } from '../devices/devices.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [DevicesModule, AuditModule],
  controllers: [ProvisionController],
  providers: [ProvisionService],
})
export class ProvisionModule {}
