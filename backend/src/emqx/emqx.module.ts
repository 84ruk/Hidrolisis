import { Module } from '@nestjs/common';
import { EmqxApiService } from './emqx-api.service';

@Module({
  providers: [EmqxApiService],
  exports: [EmqxApiService],
})
export class EmqxModule {}
