import { Module } from '@nestjs/common';
import { DevicesService } from './devices.service';
import { DevicesController } from './devices.controller';
import { MqttModule } from '../mqtt/mqtt.module';
import { ReactorModule } from '../reactor/reactor.module';
import { AuditModule } from '../audit/audit.module';
import { AlertsModule } from '../alerts/alerts.module';
import { EmqxModule } from '../emqx/emqx.module';

@Module({
  imports: [MqttModule, ReactorModule, AuditModule, AlertsModule, EmqxModule],
  providers: [DevicesService],
  controllers: [DevicesController],
  exports: [DevicesService],
})
export class DevicesModule {}
