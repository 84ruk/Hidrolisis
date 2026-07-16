import { createHash, createHmac, timingSafeEqual } from 'crypto';

export const CLAIM_TOKEN_RAW_LEN = 8;
export const CLAIM_SIGNATURE_HEX_LEN = 16;
export const CLAIM_SIGNATURE_V1_B64_LEN = 22;
export const CLAIM_HMAC_TRUNC_BYTES = 16;
export const CLAIM_SECRET_MIN_COMPAT = 16;
export const CLAIM_SECRET_MIN_STRICT = 32;

/** Legacy / v0 RAW8. */
export const CLAIM_TOKEN_LEGACY_REGEX = /^[A-Z0-9]{8}$/;
/** v0 firmado F3: RAW8.HEX16 */
export const CLAIM_TOKEN_V0_REGEX = /^[A-Z0-9]{8}\.[A-F0-9]{16}$/;
/** v1: v1.RAW8.Base64URL22 (firma case-sensitive) */
export const CLAIM_TOKEN_V1_REGEX = /^v1\.[A-Z0-9]{8}\.[A-Za-z0-9_-]{22}$/;

export type ClaimKind = 'legacy' | 'v0' | 'v1';

export interface ParsedClaimToken {
  kind: ClaimKind;
  rawToken: string;
  /** v0: hex16; v1: Base64URL22; legacy: null */
  signature: string | null;
}

export function isClaimSecretConfigured(
  secret: string | undefined,
  minLen: number = CLAIM_SECRET_MIN_COMPAT,
): boolean {
  return typeof secret === 'string' && secret.trim().length >= minLen;
}

export function isClaimSecretStrictValid(secret: string | undefined): boolean {
  return isClaimSecretConfigured(secret, CLAIM_SECRET_MIN_STRICT);
}

export function hashClaimToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

export function normalizeMacAddress(mac: string): string {
  return mac.trim().toUpperCase();
}

/**
 * Canonical v1 bytes (UTF-8), no trailing newline.
 * Spec §5.3
 */
export function buildCanonicalV1(params: {
  rawToken: string;
  deviceId: string;
  boundMac: string;
  expiresAtUnix: number;
}): Buffer {
  const { rawToken, deviceId, boundMac, expiresAtUnix } = params;
  const text =
    `v1\nrawToken=${rawToken}\ndeviceId=${deviceId}\n` +
    `boundMac=${boundMac}\nexpiresAt=${expiresAtUnix}`;
  return Buffer.from(text, 'utf8');
}

function hmacTrunc16(secret: string, canonical: Buffer): Buffer {
  return createHmac('sha256', secret).update(canonical).digest().subarray(0, CLAIM_HMAC_TRUNC_BYTES);
}

function encodeBase64Url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function decodeBase64UrlTo16(sig: string): Buffer | null {
  if (sig.length !== CLAIM_SIGNATURE_V1_B64_LEN) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(sig)) return null;
  const padded = sig + '=='.slice(0, (4 - (sig.length % 4)) % 4);
  const b64 = padded.replace(/-/g, '+').replace(/_/g, '/');
  let decoded: Buffer;
  try {
    decoded = Buffer.from(b64, 'base64');
  } catch {
    return null;
  }
  if (decoded.length !== CLAIM_HMAC_TRUNC_BYTES) return null;
  return decoded;
}

export function signClaimV1(
  rawToken: string,
  claimSecret: string,
  deviceId: string,
  boundMac: string,
  expiresAtUnix: number,
): string {
  const mac = normalizeMacAddress(boundMac);
  const canonical = buildCanonicalV1({
    rawToken,
    deviceId,
    boundMac: mac,
    expiresAtUnix,
  });
  const sig = encodeBase64Url(hmacTrunc16(claimSecret, canonical));
  return `v1.${rawToken}.${sig}`;
}

export function verifyClaimV1(
  rawToken: string,
  signatureB64Url: string,
  claimSecret: string,
  deviceId: string,
  boundMac: string,
  expiresAtUnix: number,
): boolean {
  const provided = decodeBase64UrlTo16(signatureB64Url);
  if (!provided) return false;
  const mac = normalizeMacAddress(boundMac);
  const canonical = buildCanonicalV1({
    rawToken,
    deviceId,
    boundMac: mac,
    expiresAtUnix,
  });
  const expected = hmacTrunc16(claimSecret, canonical);
  try {
    return timingSafeEqual(provided, expected);
  } catch {
    return false;
  }
}

/** v0: HMAC over `rawToken:mac` → first 16 hex chars (F3 compatible). */
export function computeClaimSignatureV0(
  rawToken: string,
  claimSecret: string,
  macAddress: string,
): string {
  const mac = normalizeMacAddress(macAddress);
  return createHmac('sha256', claimSecret)
    .update(`${rawToken}:${mac}`)
    .digest('hex')
    .slice(0, CLAIM_SIGNATURE_HEX_LEN)
    .toUpperCase();
}

export function signClaimTokenV0(
  rawToken: string,
  claimSecret: string,
  macAddress?: string | null,
): string {
  const signature = computeClaimSignatureV0(rawToken, claimSecret, macAddress ?? '');
  return `${rawToken}.${signature}`;
}

export function verifyClaimSignatureV0(
  rawToken: string,
  signature: string,
  claimSecret: string,
  macAddress: string,
): boolean {
  const expected = computeClaimSignatureV0(rawToken, claimSecret, macAddress);
  try {
    return timingSafeEqual(
      Buffer.from(signature.toUpperCase(), 'utf8'),
      Buffer.from(expected, 'utf8'),
    );
  } catch {
    return false;
  }
}

/** @deprecated alias — prefer signClaimTokenV0 / signClaimV1 */
export const computeClaimSignature = computeClaimSignatureV0;
export const signClaimToken = signClaimTokenV0;
export const verifyClaimSignature = verifyClaimSignatureV0;
export const CLAIM_TOKEN_SIGNED_REGEX = CLAIM_TOKEN_V0_REGEX;

/**
 * Parse wire claim. Only trims; never uppercases a v1 wire token.
 */
export function parseClaimToken(input: string): ParsedClaimToken | null {
  const wire = input.trim();
  if (!wire) return null;

  if (wire.startsWith('v1.')) {
    if (!CLAIM_TOKEN_V1_REGEX.test(wire)) return null;
    const parts = wire.split('.');
    if (parts.length !== 3) return null;
    return {
      kind: 'v1',
      rawToken: parts[1],
      signature: parts[2],
    };
  }

  const upper = wire.toUpperCase();
  const dot = upper.indexOf('.');
  if (dot === -1) {
    if (!CLAIM_TOKEN_LEGACY_REGEX.test(upper)) return null;
    return { kind: 'legacy', rawToken: upper, signature: null };
  }

  const rawToken = upper.slice(0, dot);
  const signature = upper.slice(dot + 1);
  if (!CLAIM_TOKEN_LEGACY_REGEX.test(rawToken)) return null;
  if (signature.length !== CLAIM_SIGNATURE_HEX_LEN || !/^[A-F0-9]+$/.test(signature)) {
    return null;
  }
  return { kind: 'v0', rawToken, signature };
}
