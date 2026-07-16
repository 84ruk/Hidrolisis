import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { MqttModule } from '../mqtt/mqtt.module';
import { OtaService } from './ota.service';
import { OtaController } from './ota.controller';

@Module({
  imports: [PrismaModule, AuditModule, MqttModule],
  providers: [OtaService],
  controllers: [OtaController],
  exports: [OtaService],
})
export class OtaModule {}
