import { Module } from '@nestjs/common';
import { CredentialLifecycleService } from './credential-lifecycle.service';
import {
  CREDENTIAL_LIFECYCLE_PUBLISHER,
  NoopCredentialLifecyclePublisher,
} from './credential-lifecycle.publisher';

@Module({
  providers: [
    CredentialLifecycleService,
    {
      provide: CREDENTIAL_LIFECYCLE_PUBLISHER,
      useClass: NoopCredentialLifecyclePublisher,
    },
  ],
  exports: [CredentialLifecycleService, CREDENTIAL_LIFECYCLE_PUBLISHER],
})
export class CredentialLifecycleModule {}
