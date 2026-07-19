/**
 * T052 — AES-256-GCM sealed secrets: nonce único, tag fail-closed, key policy.
 */
import {
  extractSealedNonceForTest,
  isSealedSecretBlob,
  noncesEqual,
  resolveSecretsAtRestKey,
  sealSecret,
  SealedSecretError,
  unsealSecret,
  SEALED_SECRET_PREFIX,
} from '../../src/common/secrets/sealed-secret';

describe('sealed-secret (T052 harden)', () => {
  const key = resolveSecretsAtRestKey({
    jwtSecret: 'test-jwt-secret-min-32-chars!!',
    nodeEnv: 'test',
  }).key;

  it('envelope v1:gcm con nonce+tag+ct; plaintext no aparece en blob', () => {
    const plain = '{"url":"http://x/ota/download/SECRETTOKEN"}';
    const sealed = sealSecret(plain, key, 'dep-1');
    expect(sealed.startsWith(SEALED_SECRET_PREFIX)).toBe(true);
    expect(isSealedSecretBlob(sealed)).toBe(true);
    expect(sealed).not.toContain('SECRETTOKEN');
    expect(sealed).not.toContain('url');
    expect(unsealSecret(sealed, key, 'dep-1')).toBe(plain);
  });

  it('nonce aleatorio único por payload', () => {
    const a = sealSecret('same-plain', key, 'dep');
    const b = sealSecret('same-plain', key, 'dep');
    expect(a).not.toBe(b);
    const na = extractSealedNonceForTest(a);
    const nb = extractSealedNonceForTest(b);
    expect(na.length).toBe(12);
    expect(noncesEqual(na, nb)).toBe(false);
  });

  it('tag / AAD inválido ⇒ SealedSecretError fail-closed (sin detalle)', () => {
    const sealed = sealSecret('secret', key, 'dep-1');
    expect(() => unsealSecret(sealed, key, 'dep-2')).toThrow(SealedSecretError);
    const tampered = sealed.slice(0, -4) + 'xxxx';
    try {
      unsealSecret(tampered, key, 'dep-1');
      fail('expected throw');
    } catch (e) {
      expect(e).toBeInstanceOf(SealedSecretError);
      expect((e as Error).message).toBe('sealed_secret_unavailable');
      expect(String(e)).not.toContain('SECRETTOKEN');
      expect(String(e)).not.toContain(SEALED_SECRET_PREFIX);
      expect(String(e)).not.toMatch(/openssl|Unsupported state|unable to authenticate/i);
    }
  });

  it('formato desconocido ⇒ fail-closed', () => {
    expect(() => unsealSecret('v0:gcm:abc', key)).toThrow(SealedSecretError);
    expect(() => unsealSecret('not-sealed', key)).toThrow(SealedSecretError);
  });

  it('production exige SECRETS_AT_REST_KEY (no JWT fallback)', () => {
    expect(() =>
      resolveSecretsAtRestKey({
        jwtSecret: 'test-jwt-secret-min-32-chars!!',
        nodeEnv: 'production',
      }),
    ).toThrow(/SECRETS_AT_REST_KEY_required/);
  });

  it('development/test permiten JWT lab fallback', () => {
    const lab = resolveSecretsAtRestKey({
      jwtSecret: 'test-jwt-secret-min-32-chars!!',
      nodeEnv: 'development',
    });
    expect(lab.source).toBe('jwt_lab_fallback');

    const hex = 'ab'.repeat(32);
    const prod = resolveSecretsAtRestKey({
      secretsAtRestKey: hex,
      nodeEnv: 'production',
    });
    expect(prod.source).toBe('secrets_at_rest_key');
    expect(prod.key.length).toBe(32);
  });

  it('misma SECRETS_AT_REST_KEY reproduce unseal tras “rotar” JWT', () => {
    const hex = 'cd'.repeat(32);
    const before = resolveSecretsAtRestKey({
      secretsAtRestKey: hex,
      jwtSecret: 'jwt-old-should-not-matter!!!!!!!!!!',
      nodeEnv: 'production',
    });
    const sealed = sealSecret('payload-stable', before.key, 'dep-x');
    const afterJwtRotate = resolveSecretsAtRestKey({
      secretsAtRestKey: hex,
      jwtSecret: 'jwt-new-rotated-different-value!!!!',
      nodeEnv: 'production',
    });
    expect(unsealSecret(sealed, afterJwtRotate.key, 'dep-x')).toBe(
      'payload-stable',
    );
  });
});
