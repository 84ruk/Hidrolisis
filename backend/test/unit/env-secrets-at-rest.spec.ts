/**
 * T052 — env: SECRETS_AT_REST_KEY required in production.
 */
import { envSchema } from '../../src/config/env.schema';

describe('env SECRETS_AT_REST_KEY (T052)', () => {
  const baseProd = {
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    JWT_SECRET: 'change-me-in-production-min-32-chars',
    NODE_ENV: 'production',
    FRONTEND_URL: 'https://app.example.com',
    OTA_BASE_URL: 'https://api.example.com',
    CLAIM_SECRET: 'claim-secret-min-32-characters-xxxx',
  };

  it('production sin SECRETS_AT_REST_KEY ⇒ inválido', () => {
    const { error } = envSchema.validate(baseProd);
    expect(error).toBeDefined();
    expect(error?.details.some((d) => d.path.includes('SECRETS_AT_REST_KEY'))).toBe(
      true,
    );
  });

  it('production con SECRETS_AT_REST_KEY ⇒ ok', () => {
    const { error } = envSchema.validate({
      ...baseProd,
      SECRETS_AT_REST_KEY: 'ab'.repeat(32),
    });
    expect(error).toBeUndefined();
  });

  it('development sin SECRETS_AT_REST_KEY ⇒ ok (lab fallback)', () => {
    const { error } = envSchema.validate({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      JWT_SECRET: 'change-me-in-production-min-32-chars',
      NODE_ENV: 'development',
    });
    expect(error).toBeUndefined();
  });
});
