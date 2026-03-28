import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ReactorGateway } from './reactor.gateway';
import { LotService } from './services/lot.service';
import { TelemetryService } from './services/telemetry.service';
import { AlarmService } from './services/alarm.service';
import { ReactorController } from './controllers/reactor.controller';
import { MqttModule } from '../mqtt/mqtt.module';
import { UsersModule } from '../users/users.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [
    MqttModule,
    UsersModule,
    AuditModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('JWT_SECRET'),
        signOptions: {
          expiresIn: config.get<string>('JWT_ACCESS_EXPIRATION') ?? '15m',
        },
      }),
      inject: [ConfigService],
    }),
  ],
  providers: [ReactorGateway, LotService, TelemetryService, AlarmService],
  controllers: [ReactorController],
  exports: [ReactorGateway],
})
export class ReactorModule {}
