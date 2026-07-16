import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import appConfig from './config/app.config';
import { PrismaModule } from './prisma/prisma.module';
import { UsersModule } from './users/users.module';
import { MailModule } from './mail/mail.module';
import { AuthModule } from './auth/auth.module';
import { MqttModule } from './mqtt/mqtt.module';
import { ReactorModule } from './reactor/reactor.module';
import { DevicesModule } from './devices/devices.module';
import { CsrfMiddleware } from './common/middleware/csrf.middleware';
import { AuditModule } from './audit/audit.module';
import { AlertsModule } from './alerts/alerts.module';
import { ProvisionModule } from './provision/provision.module';
import { TenantsModule } from './tenants/tenants.module';
import { OtaModule } from './ota/ota.module';
import { CredentialLifecycleModule } from './credential-lifecycle/credential-lifecycle.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [appConfig],
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ([
        // Throttle general: cubre todos los endpoints de la API.
        // Los controladores API usan @SkipThrottle({ auth: true }) para solo quedar sujetos a éste.
        {
          name: 'general',
          ttl:   config.get<number>('throttle.ttlMs')!,
          limit: config.get<number>('throttle.limit')!,
        },
        // Throttle estricto: solo aplica a endpoints sensibles (login, register, forgot, reset, provision).
        // Los controladores API usan @SkipThrottle({ auth: true }) para omitirlo.
        // Los callbacks MQTT usan @SkipThrottle() para omitir ambos.
        {
          name: 'auth',
          ttl:   config.get<number>('throttle.authTtlMs')!,
          limit: config.get<number>('throttle.authLimit')!,
        },
      ]),
    }),
    EventEmitterModule.forRoot(),
    PrismaModule,
    UsersModule,
    MailModule,
    AuthModule,
    AuditModule,
    AlertsModule,
    MqttModule,
    ReactorModule,
    DevicesModule,
    ProvisionModule,
    TenantsModule,
    OtaModule,
    CredentialLifecycleModule,
  ],
  providers: [
    CsrfMiddleware,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CsrfMiddleware).forRoutes('*');
  }
}
