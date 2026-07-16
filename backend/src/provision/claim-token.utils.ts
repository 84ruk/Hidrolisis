import { createHash, createHmac, timingSafeEqual } from 'crypto';

export const CLAIM_TOKEN_RAW_LEN = 8;
export const CLAIM_SIGNATURE_HEX_LEN = 16;

/** Formato firmado: `XXXXXXXX.HHHHHHHHHHHHHHHH` (HMAC-SHA256 truncado a 16 hex). */
export const CLAIM_TOKEN_SIGNED_REGEX = /^[A-Z0-9]{8}\.[A-F0-9]{16}$/;
export const CLAIM_TOKEN_LEGACY_REGEX = /^[A-Z0-9]{8}$/;

export interface ParsedClaimToken {
  rawToken: string;
  signature: string | null;
}

export function isClaimSecretConfigured(secret: string | undefined): boolean {
  return typeof secret === 'string' && secret.trim().length >= 16;
}

export function hashClaimToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

export function parseClaimToken(input: string): ParsedClaimToken | null {
  const wire = input.trim().toUpperCase();
  const dot = wire.indexOf('.');

  if (dot === -1) {
    if (!CLAIM_TOKEN_LEGACY_REGEX.test(wire)) return null;
    return { rawToken: wire, signature: null };
  }

  const rawToken = wire.slice(0, dot);
  const signature = wire.slice(dot + 1);
  if (!CLAIM_TOKEN_LEGACY_REGEX.test(rawToken)) return null;
  if (signature.length !== CLAIM_SIGNATURE_HEX_LEN || !/^[A-F0-9]+$/.test(signature)) {
    return null;
  }

  return { rawToken, signature };
}

/** HMAC sobre `rawToken:macAddress` (MAC vacío si no hay binding). */
export function computeClaimSignature(
  rawToken: string,
  claimSecret: string,
  macAddress: string,
): string {
  const mac = macAddress.toUpperCase();
  return createHmac('sha256', claimSecret)
    .update(`${rawToken}:${mac}`)
    .digest('hex')
    .slice(0, CLAIM_SIGNATURE_HEX_LEN)
    .toUpperCase();
}

export function signClaimToken(
  rawToken: string,
  claimSecret: string,
  macAddress?: string | null,
): string {
  const signature = computeClaimSignature(rawToken, claimSecret, macAddress ?? '');
  return `${rawToken}.${signature}`;
}

export function verifyClaimSignature(
  rawToken: string,
  signature: string,
  claimSecret: string,
  macAddress: string,
): boolean {
  const expected = computeClaimSignature(rawToken, claimSecret, macAddress);
  try {
    return timingSafeEqual(
      Buffer.from(signature.toUpperCase(), 'utf8'),
      Buffer.from(expected, 'utf8'),
    );
  } catch {
    return false;
  }
}
