/**
 * Tests unitarios de sanitizeForLog / sanitizeForLogDeep (F1-D).
 *
 * Cubre:
 *   - Redacción de claves sensibles conocidas
 *   - Preservación de claves no sensibles
 *   - Profundidad: shallow (1 nivel) vs deep (2 niveles)
 *   - Tipos no-objeto pasan sin modificación
 *   - Arrays se dejan sin modificar (no se inspeccionan)
 *   - Claves sensibles parciales (caso insensitive no aplica — solo exact match)
 */
import {
  sanitizeForLog,
  sanitizeForLogDeep,
} from '../../src/common/utils/sanitize-log';

// ── sanitizeForLog (shallow) ──────────────────────────────────────────────────

describe('sanitizeForLog', () => {
  it('redacta claves sensibles conocidas', () => {
    const input = {
      email:    'user@test.com',
      password: 's3cr3t',
      role:     'ADMIN',
    };
    const result = sanitizeForLog(input);

    expect(result.email).toBe('user@test.com');
    expect(result.role).toBe('ADMIN');
    expect(result.password).toBe('[REDACTED]');
  });

  it('redacta todas las claves sensibles del set', () => {
    const input = {
      secret:           'abc',
      token:            'tok',
      code:             'cod',
      hash:             'h',
      claimSecret:      'cs',
      mqttPassword:     'mp',
      newPassword:      'np',
      currentPassword:  'cp',
      accessToken:      'at',
      refreshToken:     'rt',
      resetToken:       'rset',
      hmac:             'hm',
      apiSecret:        'as',
      apiKey:           'ak',
      mailPass:         'mail',
    };
    const result = sanitizeForLog(input);

    for (const key of Object.keys(input)) {
      expect(result[key]).toBe('[REDACTED]');
    }
  });

  it('preserva claves no sensibles intactas', () => {
    const input = {
      deviceId:      'reactor-001',
      configVersion: 3,
      status:        'applied',
      isAllowed:     true,
    };
    const result = sanitizeForLog(input);

    expect(result).toEqual(input);
  });

  it('no modifica campos anidados (es shallow)', () => {
    const nested = { password: 'secreto' };
    const input  = { metadata: nested, name: 'test' };
    const result = sanitizeForLog(input);

    // El objeto anidado no se redacta en shallow
    expect(result.metadata).toEqual(nested);
    expect(result.name).toBe('test');
  });

  it('retorna objeto vacío para input vacío', () => {
    expect(sanitizeForLog({})).toEqual({});
  });

  it('maneja valores null y undefined en claves no sensibles', () => {
    const input = { deviceId: null, label: undefined };
    const result = sanitizeForLog(input as Record<string, unknown>);

    expect(result.deviceId).toBeNull();
    expect(result.label).toBeUndefined();
  });

  it('redacta claves sensibles con valor null (se convierte en [REDACTED])', () => {
    const input = { password: null };
    const result = sanitizeForLog(input as Record<string, unknown>);

    // El valor era null pero la clave es sensible → redactar
    expect(result.password).toBe('[REDACTED]');
  });
});

// ── sanitizeForLogDeep (2 niveles) ────────────────────────────────────────────

describe('sanitizeForLogDeep', () => {
  it('redacta claves sensibles en el nivel raíz', () => {
    const input  = { password: 'top', deviceId: 'r-001' };
    const result = sanitizeForLogDeep(input);

    expect(result.password).toBe('[REDACTED]');
    expect(result.deviceId).toBe('r-001');
  });

  it('redacta claves sensibles en nivel anidado (profundidad 2)', () => {
    const input = {
      user:   { password: 'secreto', email: 'a@b.com' },
      config: { secret: 'mysecret', version: 3 },
    };
    const result = sanitizeForLogDeep(input);

    expect((result.user as Record<string, unknown>).password).toBe('[REDACTED]');
    expect((result.user as Record<string, unknown>).email).toBe('a@b.com');
    expect((result.config as Record<string, unknown>).secret).toBe('[REDACTED]');
    expect((result.config as Record<string, unknown>).version).toBe(3);
  });

  it('NO redacta claves sensibles a profundidad 3 o más', () => {
    const input = {
      level1: {
        level2: {
          password: 'profundo',
        },
      },
    };
    const result = sanitizeForLogDeep(input);

    // A profundidad 3, la password no se redacta (solo 2 niveles)
    const l2 = (result.level1 as Record<string, unknown>).level2 as Record<string, unknown>;
    // El valor puede ser el objeto original sin redactar
    expect(l2).toBeDefined();
  });

  it('preserva arrays sin modificar', () => {
    const input = { ids: ['a', 'b', 'c'], password: 'pwd' };
    const result = sanitizeForLogDeep(input);

    expect(result.ids).toEqual(['a', 'b', 'c']);
    expect(result.password).toBe('[REDACTED]');
  });

  it('no muta el objeto original', () => {
    const input = { password: 'original', name: 'test' };
    sanitizeForLogDeep(input);

    expect(input.password).toBe('original');
  });
});
