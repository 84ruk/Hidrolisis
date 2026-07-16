import { INestApplication } from '@nestjs/common';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import request from 'supertest';
import {
  createE2eApp,
  truncateUsers,
  createUserInDb,
  loginUser,
  loginWithCookies,
  assertNoSensitiveFields,
} from './test-utils';
import { Role } from '@prisma/client';

describe('Auth (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createE2eApp(AppModule);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateUsers(prisma);
  });

  describe('POST /auth/register', () => {
    it('retorna 403 si el registro público está deshabilitado', async () => {
      await request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: 'user@test.com',
          password: 'Password123!',
          firstName: 'Test',
          lastName: 'User',
        })
        .expect(403);
    });

    it('crea usuario USER si ALLOW_PUBLIC_REGISTRATION=true', async () => {
      const previous = process.env.ALLOW_PUBLIC_REGISTRATION;
      process.env.ALLOW_PUBLIC_REGISTRATION = 'true';
      const localApp = await createE2eApp(AppModule);

      try {
        const res = await request(localApp.getHttpServer())
          .post('/auth/register')
          .send({
            email: 'user@test.com',
            password: 'Password123!',
            firstName: 'Test',
            lastName: 'User',
          })
          .expect(201);

        expect(res.body).toHaveProperty('user');
        expect(res.body.user.email).toBe('user@test.com');
        expect(res.body.user.role).toBe(Role.USER);
        expect(res.body).toHaveProperty('accessToken');
        expect(res.body).toHaveProperty('refreshToken');
        expect(res.body.user).not.toHaveProperty('passwordHash');
        const cookies = (res.headers['set-cookie'] as unknown as string[]) ?? [];
        const cookieStr = cookies.join(';');
        expect(cookieStr).toContain('auth_access_token=');
        expect(cookieStr).toContain('auth_refresh_token=');
        expect(cookieStr).toContain('auth_csrf_token=');
        assertNoSensitiveFields(res.body);
      } finally {
        await localApp.close();
        if (previous === undefined) {
          delete process.env.ALLOW_PUBLIC_REGISTRATION;
        } else {
          process.env.ALLOW_PUBLIC_REGISTRATION = previous;
        }
      }
    });
  });

  describe('POST /auth/login', () => {
    it('con credenciales correctas retorna tokens', async () => {
      await createUserInDb(prisma, {
        email: 'login@test.com',
        password: 'Pass123!',
        role: Role.USER,
      });

      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'login@test.com', password: 'Pass123!' })
        .expect(201);

      expect(res.body.accessToken).toBeDefined();
      expect(res.body.refreshToken).toBeDefined();
      expect(res.body.user.email).toBe('login@test.com');
      const cookies = (res.headers['set-cookie'] as unknown as string[]) ?? [];
      const cookieStr = cookies.join(';');
      expect(cookieStr).toContain('auth_access_token=');
      expect(cookieStr).toContain('auth_refresh_token=');
      expect(cookieStr).toContain('auth_csrf_token=');
      assertNoSensitiveFields(res.body);
    });

    it('con credenciales incorrectas retorna 401 y mensaje neutro', async () => {
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'nobody@test.com', password: 'WrongPass' })
        .expect(401);

      expect(res.body.message).toBeDefined();
      expect(String(res.body.message).toLowerCase()).not.toContain('email');
      expect(String(res.body.message).toLowerCase()).not.toContain('exist');
    });
  });

  describe('GET /auth/me', () => {
    it('con accessToken válido retorna user', async () => {
      await createUserInDb(prisma, {
        email: 'me@test.com',
        password: 'Pass123!',
        role: Role.USER,
      });
      const { accessToken } = await loginUser(app.getHttpServer(), 'me@test.com', 'Pass123!');

      const res = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(res.body.email).toBe('me@test.com');
      expect(res.body).not.toHaveProperty('passwordHash');
      assertNoSensitiveFields(res.body);
    });
  });

  describe('POST /auth/refresh', () => {
    it('con refresh válido retorna nuevos tokens', async () => {
      await createUserInDb(prisma, {
        email: 'refresh@test.com',
        password: 'Pass123!',
        role: Role.USER,
      });
      const { refreshToken } = await loginUser(app.getHttpServer(), 'refresh@test.com', 'Pass123!');

      const res = await request(app.getHttpServer())
        .post('/auth/refresh')
        .send({ refreshToken })
        .expect(201);

      expect(res.body.accessToken).toBeDefined();
      expect(res.body.refreshToken).toBeDefined();
      assertNoSensitiveFields(res.body);
    });

    it('con cookies + csrf retorna nuevos tokens y set-cookie', async () => {
      await createUserInDb(prisma, {
        email: 'refresh-cookie@test.com',
        password: 'Pass123!',
        role: Role.USER,
      });
      const { cookieHeader, csrfToken } = await loginWithCookies(
        app.getHttpServer(),
        'refresh-cookie@test.com',
        'Pass123!',
      );

      const res = await request(app.getHttpServer())
        .post('/auth/refresh')
        .set('Cookie', cookieHeader)
        .set('X-CSRF-Token', csrfToken)
        .send({})
        .expect(201);

      const cookies = (res.headers['set-cookie'] as unknown as string[]) ?? [];
      const cookieStr = cookies.join(';');
      expect(cookieStr).toContain('auth_access_token=');
      expect(cookieStr).toContain('auth_refresh_token=');
      expect(cookieStr).toContain('auth_csrf_token=');
    });
  });

  describe('POST /auth/logout', () => {
    it('invalida refresh (refresh posterior falla)', async () => {
      await createUserInDb(prisma, {
        email: 'logout@test.com',
        password: 'Pass123!',
        role: Role.USER,
      });
      const { refreshToken } = await loginUser(app.getHttpServer(), 'logout@test.com', 'Pass123!');

      await request(app.getHttpServer())
        .post('/auth/logout')
        .send({ refreshToken })
        .expect(201);

      await request(app.getHttpServer())
        .post('/auth/refresh')
        .send({ refreshToken })
        .expect(401);
    });

    it('con cookies + csrf limpia cookies', async () => {
      await createUserInDb(prisma, {
        email: 'logout-cookie@test.com',
        password: 'Pass123!',
        role: Role.USER,
      });
      const { cookieHeader, csrfToken } = await loginWithCookies(
        app.getHttpServer(),
        'logout-cookie@test.com',
        'Pass123!',
      );

      const res = await request(app.getHttpServer())
        .post('/auth/logout')
        .set('Cookie', cookieHeader)
        .set('X-CSRF-Token', csrfToken)
        .send({})
        .expect(201);

      const cookies = (res.headers['set-cookie'] as unknown as string[]) ?? [];
      const cookieStr = cookies.join(';');
      expect(cookieStr).toContain('auth_access_token=');
      expect(cookieStr).toContain('auth_refresh_token=');
      expect(cookieStr).toContain('auth_csrf_token=');
    });
  });

  describe('PATCH /auth/password', () => {
    it('sin token → 401', async () => {
      await request(app.getHttpServer())
        .patch('/auth/password')
        .send({ currentPassword: 'Old1!Pass', newPassword: 'New1!Pass' })
        .expect(401);
    });

    it('contraseña actual incorrecta → 401', async () => {
      await createUserInDb(prisma, {
        email: 'chpwd@test.com',
        password: 'Current1!Pass',
        role: Role.USER,
      });
      const { accessToken } = await loginUser(app.getHttpServer(), 'chpwd@test.com', 'Current1!Pass');

      await request(app.getHttpServer())
        .patch('/auth/password')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ currentPassword: 'Wrong1!Pass', newPassword: 'New1!Pass' })
        .expect(401);
    });

    it('contraseña nueva igual a la actual → 400', async () => {
      await createUserInDb(prisma, {
        email: 'chpwd2@test.com',
        password: 'Same1!Pass',
        role: Role.USER,
      });
      const { accessToken } = await loginUser(app.getHttpServer(), 'chpwd2@test.com', 'Same1!Pass');

      await request(app.getHttpServer())
        .patch('/auth/password')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ currentPassword: 'Same1!Pass', newPassword: 'Same1!Pass' })
        .expect(400);
    });

    it('contraseña nueva débil (sin símbolo) → 400', async () => {
      await createUserInDb(prisma, {
        email: 'chpwd3@test.com',
        password: 'Current1!Pass',
        role: Role.USER,
      });
      const { accessToken } = await loginUser(app.getHttpServer(), 'chpwd3@test.com', 'Current1!Pass');

      await request(app.getHttpServer())
        .patch('/auth/password')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ currentPassword: 'Current1!Pass', newPassword: 'weakpassword' })
        .expect(400);
    });

    it('cambio correcto → 200 e invalida refresh token', async () => {
      await createUserInDb(prisma, {
        email: 'chpwd4@test.com',
        password: 'Current1!Pass',
        role: Role.USER,
      });
      const { accessToken, refreshToken } = await loginUser(
        app.getHttpServer(),
        'chpwd4@test.com',
        'Current1!Pass',
      );

      await request(app.getHttpServer())
        .patch('/auth/password')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ currentPassword: 'Current1!Pass', newPassword: 'New1!Pass#X' })
        .expect(200);

      // El refresh token anterior ya no es válido
      await request(app.getHttpServer())
        .post('/auth/refresh')
        .send({ refreshToken })
        .expect(401);
    });

    it('tras cambio de contraseña se puede login con la nueva', async () => {
      await createUserInDb(prisma, {
        email: 'chpwd5@test.com',
        password: 'Current1!Pass',
        role: Role.USER,
      });
      const { accessToken } = await loginUser(app.getHttpServer(), 'chpwd5@test.com', 'Current1!Pass');

      await request(app.getHttpServer())
        .patch('/auth/password')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ currentPassword: 'Current1!Pass', newPassword: 'New1!Pass#X' })
        .expect(200);

      // Login con la nueva contraseña funciona
      await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'chpwd5@test.com', password: 'New1!Pass#X' })
        .expect(201);

      // Login con la contraseña vieja falla
      await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'chpwd5@test.com', password: 'Current1!Pass' })
        .expect(401);
    });
  });
});
