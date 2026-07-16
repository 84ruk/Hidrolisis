import appConfig from '../../src/config/app.config';

describe('app.config claim fail-closed', () => {
  const prev = { ...process.env };

  afterEach(() => {
    process.env = { ...prev };
  });

  function minimalEnv(overrides: Record<string, string>) {
    process.env = {
      ...prev,
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      JWT_SECRET: 'jwt-secret-minimum-32-characters-long!!',
      MQTT_BROKER_URL: 'mqtt://localhost:1883',
      CLAIM_STRICT: 'false',
      CLAIM_SECRET: '',
      ...overrides,
    };
  }

  it('CLAIM_STRICT=true con secret corto falla al bootstrap', () => {
    minimalEnv({
      CLAIM_STRICT: 'true',
      CLAIM_SECRET: 'only-sixteen-chars',
    });
    expect(() => appConfig()).toThrow(/CLAIM_STRICT=true requires CLAIM_SECRET/);
  });

  it('CLAIM_STRICT=true con secret >=32 arranca', () => {
    minimalEnv({
      CLAIM_STRICT: 'true',
      CLAIM_SECRET: 'valid-claim-secret-32-characters-min',
    });
    const cfg = appConfig();
    expect(cfg.provisioning.claimStrict).toBe(true);
  });
});
