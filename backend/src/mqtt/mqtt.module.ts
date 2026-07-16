import { Module, forwardRef } from '@nestjs/common';
import { MqttService } from './mqtt.service';
import { MqttAuthController } from './mqtt-auth.controller';
import { MqttHttpAuthGuard } from './guards/mqtt-http-auth.guard';
import { MosquittoLocalService } from './mosquitto-local.service';
import { AlertsModule } from '../alerts/alerts.module';
import { CredentialLifecycleModule } from '../credential-lifecycle/credential-lifecycle.module';

@Module({
  imports: [AlertsModule, forwardRef(() => CredentialLifecycleModule)],
  controllers: [MqttAuthController],
  providers: [MqttService, MqttHttpAuthGuard, MosquittoLocalService],
  exports: [MqttService, MosquittoLocalService],
})
export class MqttModule {}
