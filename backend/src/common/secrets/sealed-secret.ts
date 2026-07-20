import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'crypto';

/**
 * Envelope at-rest v1:
 *   `v1:gcm:` + base64url( nonce[12] || tag[16] || ciphertext )
 *
 * - nonce: 96-bit aleatorio **único por seal** (NUNCA reutilizar con la misma key)
 * - tag: GCM 128-bit; fallo de autenticación ⇒ fail-closed (`SealedSecretError`)
 * - versión en prefijo; formatos desconocidos ⇒ fail-closed
 */

export const SEALED_SECRET_PREFIX = 'v1:gcm:';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const PURPOSE_OTA_TRIGGER = 'hidrolisis/ota-trigger-payload/v1';

/** Error opaco: sin detalle crypto, sin blob, sin plaintext. Seguro para logs HTTP. */
export class SealedSecretError extends Error {
  readonly code = 'sealed_secret_unavailable';

  constructor() {
    super('sealed_secret_unavailable');
    this.name = 'SealedSecretError';
  }
}

export type SecretsAtRestSource = 'secrets_at_rest_key' | 'jwt_lab_fallback';

export type ResolvedSecretsAtRestKey = {
  key: Buffer;
  source: SecretsAtRestSource;
};

/**
 * Resuelve clave at-rest.
 * - `SECRETS_AT_REST_KEY` obligatorio fuera de development/test (prod).
 * - HKDF(JWT_SECRET) solo fallback lab/local: rotar JWT en prod no debe
 *   invalidar triggers pendientes cifrados con clave dedicada.
 */
export function resolveSecretsAtRestKey(opts: {
  secretsAtRestKey?: string | null;
  jwtSecret?: string | null;
  nodeEnv?: string | null;
}): ResolvedSecretsAtRestKey {
  const nodeEnv = opts.nodeEnv ?? 'development';
  const allowJwtFallback = nodeEnv === 'development' || nodeEnv === 'test';
  const explicit = opts.secretsAtRestKey?.trim();

  if (explicit) {
    return {
      key: normalizeKeyMaterial(explicit),
      source: 'secrets_at_rest_key',
    };
  }

  if (!allowJwtFallback) {
    throw new Error('SECRETS_AT_REST_KEY_required');
  }

  const jwt = opts.jwtSecret?.trim();
  if (!jwt) {
    throw new Error('secrets_at_rest_key_or_jwt_secret_required');
  }

  return {
    key: Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.from(jwt, 'utf8'),
        Buffer.alloc(0),
        PURPOSE_OTA_TRIGGER,
        KEY_BYTES,
      ),
    ),
    source: 'jwt_lab_fallback',
  };
}

function normalizeKeyMaterial(raw: string): Buffer {
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  try {
    const b64 = Buffer.from(raw, 'base64');
    if (b64.length === KEY_BYTES) {
      return b64;
    }
  } catch {
    /* fall through */
  }
  return createHash('sha256').update(raw, 'utf8').digest();
}

function assertKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) {
    throw new SealedSecretError();
  }
}

/**
 * Cifrado autenticado AES-256-GCM.
 * Nonce aleatorio único por llamada; empaquetado con tag y versión.
 * AAD opcional (p.ej. deploymentId) liga el blob al registro.
 */
export function sealSecret(
  plaintext: string,
  key: Buffer,
  aad?: string,
): string {
  assertKey(key);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  if (aad) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const ct = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  if (tag.length !== TAG_BYTES) {
    throw new SealedSecretError();
  }
  const packed = Buffer.concat([nonce, tag, ct]);
  return `${SEALED_SECRET_PREFIX}${packed.toString('base64url')}`;
}

/**
 * Unseal fail-closed: cualquier fallo de formato/tag/AAD ⇒ `SealedSecretError`
 * sin encadenar mensajes de OpenSSL ni devolver ciphertext.
 */
export function unsealSecret(
  sealed: string,
  key: Buffer,
  aad?: string,
): string {
  assertKey(key);
  if (typeof sealed !== 'string' || !sealed.startsWith(SEALED_SECRET_PREFIX)) {
    throw new SealedSecretError();
  }

  let packed: Buffer;
  try {
    packed = Buffer.from(sealed.slice(SEALED_SECRET_PREFIX.length), 'base64url');
  } catch {
    throw new SealedSecretError();
  }

  if (packed.length < NONCE_BYTES + TAG_BYTES + 1) {
    throw new SealedSecretError();
  }

  const nonce = packed.subarray(0, NONCE_BYTES);
  const tag = packed.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
  const ct = packed.subarray(NONCE_BYTES + TAG_BYTES);

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    if (aad) {
      decipher.setAAD(Buffer.from(aad, 'utf8'));
    }
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString(
      'utf8',
    );
  } catch {
    // Tag mismatch / AAD / corrupt → fail-closed opaco
    throw new SealedSecretError();
  }
}

export function isSealedSecretBlob(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(SEALED_SECRET_PREFIX);
}

/** Extrae nonce del envelope (solo tests / diagnóstico interno — no loguear). */
export function extractSealedNonceForTest(sealed: string): Buffer {
  if (!sealed.startsWith(SEALED_SECRET_PREFIX)) {
    throw new SealedSecretError();
  }
  const packed = Buffer.from(sealed.slice(SEALED_SECRET_PREFIX.length), 'base64url');
  return packed.subarray(0, NONCE_BYTES);
}

/** Comparación constante de dos nonces (tests de unicidad). */
export function noncesEqual(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
