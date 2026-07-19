import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { MqttModule } from '../mqtt/mqtt.module';
import { DevicesModule } from '../devices/devices.module';
import { OtaService } from './ota.service';
import { OtaController } from './ota.controller';
import { OtaStatusCoordinator } from './ota-status.coordinator';
import { OtaConfirmationWatchdog } from './ota-confirmation-watchdog';
import { OtaRolloutService } from './ota-rollout.service';
import { OtaRolloutDispatcher } from './ota-rollout.dispatcher';
import { OtaRolloutStatusBridge } from './ota-rollout-status.bridge';

@Module({
  imports: [PrismaModule, AuditModule, MqttModule, DevicesModule],
  providers: [
    OtaService,
    OtaStatusCoordinator,
    OtaConfirmationWatchdog,
    OtaRolloutService,
    OtaRolloutDispatcher,
    OtaRolloutStatusBridge,
  ],
  controllers: [OtaController],
  exports: [OtaService, OtaRolloutService, OtaRolloutDispatcher],
})
export class OtaModule {}
