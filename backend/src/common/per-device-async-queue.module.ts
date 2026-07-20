import { Global, Module } from '@nestjs/common';
import { PerDeviceAsyncQueue } from './per-device-async-queue';

@Global()
@Module({
  providers: [PerDeviceAsyncQueue],
  exports: [PerDeviceAsyncQueue],
})
export class PerDeviceAsyncQueueModule {}
