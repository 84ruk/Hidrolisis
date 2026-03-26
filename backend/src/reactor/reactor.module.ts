import { Module } from '@nestjs/common';
import { ReactorGateway } from './reactor.gateway';
import { LotService } from './services/lot.service';
import { TelemetryService } from './services/telemetry.service';
import { AlarmService } from './services/alarm.service';
import { ReactorController } from './controllers/reactor.controller';
import { MqttModule } from '../mqtt/mqtt.module';

@Module({
  imports: [MqttModule],
  providers: [ReactorGateway, LotService, TelemetryService, AlarmService],
  controllers: [ReactorController],
})
export class ReactorModule {}
