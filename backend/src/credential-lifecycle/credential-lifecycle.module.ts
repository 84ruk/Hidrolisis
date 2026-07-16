import { Module, forwardRef } from '@nestjs/common';
import { MqttModule } from '../mqtt/mqtt.module';
import { CredentialLifecycleService } from './credential-lifecycle.service';
import { CREDENTIAL_LIFECYCLE_PUBLISHER } from './credential-lifecycle.publisher';
import { MqttCredentialLifecyclePublisher } from './mqtt-credential-lifecycle.publisher';

@Module({
  imports: [forwardRef(() => MqttModule)],
  providers: [
    CredentialLifecycleService,
    MqttCredentialLifecyclePublisher,
    {
      provide: CREDENTIAL_LIFECYCLE_PUBLISHER,
      useExisting: MqttCredentialLifecyclePublisher,
    },
  ],
  exports: [CredentialLifecycleService, CREDENTIAL_LIFECYCLE_PUBLISHER],
})
export class CredentialLifecycleModule {}
