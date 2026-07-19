import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { MqttModule } from '../mqtt/mqtt.module';
import { DevicesModule } from '../devices/devices.module';
import { OtaService } from './ota.service';
import { OtaController } from './ota.controller';
import { OtaStatusCoordinator } from './ota-status.coordinator';
import { OtaConfirmationWatchdog } from './ota-confirmation-watchdog';

@Module({
  imports: [PrismaModule, AuditModule, MqttModule, DevicesModule],
  providers: [OtaService, OtaStatusCoordinator, OtaConfirmationWatchdog],
  controllers: [OtaController],
  exports: [OtaService],
})
export class OtaModule {}
