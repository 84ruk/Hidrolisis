import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);

  const nodeEnv    = config.get<string>('NODE_ENV') ?? 'development';
  const frontendUrl = config.get<string>('frontendUrl')!;
  const isProd     = nodeEnv === 'production';

  // ── Seguridad HTTP ──────────────────────────────────────────────────────────
  // helmet añade headers de seguridad: CSP, HSTS, X-Frame-Options, etc.
  app.use(helmet());
  app.use(cookieParser());

  // ── CORS ────────────────────────────────────────────────────────────────────
  // Producción: solo el dominio del frontend configurado en FRONTEND_URL.
  // Desarrollo: agrega localhost al origen permitido.
  const allowedOrigins: string[] = [frontendUrl];
  if (!isProd) {
    allowedOrigins.push(
      'http://localhost:3000',
      'http://localhost:3001',
      'http://127.0.0.1:3000',
      'http://127.0.0.1:3001',
    );
  }

  app.enableCors({
    origin: allowedOrigins,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    credentials: true,
  });

  // ── Validación global de DTOs ───────────────────────────────────────────────
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // ── Swagger (solo en no-producción) ────────────────────────────────────────
  if (!isProd) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Hidrolisis API')
      .setDescription('API de autenticación, dispositivos y reactor')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document);
  }

  const port = config.get<number>('PORT') ?? 3001;
  await app.listen(port, '0.0.0.0');
}

bootstrap();
