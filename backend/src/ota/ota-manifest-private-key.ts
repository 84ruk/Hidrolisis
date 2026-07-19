/**
 * Resolución de clave privada OTA (023-B2a).
 * Mutuamente exclusivo: PEM en env XOR ruta a archivo local.
 * Valores vacíos / solo whitespace = no configurado.
 * Nunca loguear PEM, ruta, URL ni token (detail no lleva path).
 */

import { readFileSync } from 'fs';

export type ManifestPrivateKeySource =
  | { ok: true; pem: string; source: 'pem' | 'file' }
  | {
      ok: false;
      reason: 'missing' | 'both' | 'file_unreadable' | 'file_empty';
    };

function isConfigured(value?: string | null): boolean {
  return (value?.trim() ?? '').length > 0;
}

export function resolveManifestPrivateKeyPem(input: {
  pemFromEnv?: string | null;
  filePathFromEnv?: string | null;
  /** Inyectable en tests; default fs.readFileSync utf8 */
  readFile?: (path: string) => string;
}): ManifestPrivateKeySource {
  const hasPem = isConfigured(input.pemFromEnv);
  const hasFile = isConfigured(input.filePathFromEnv);

  if (hasPem && hasFile) {
    return { ok: false, reason: 'both' };
  }
  if (!hasPem && !hasFile) {
    return { ok: false, reason: 'missing' };
  }

  if (hasPem) {
    const pem = input.pemFromEnv!.replace(/\\n/g, '\n').trim();
    if (!pem) {
      return { ok: false, reason: 'missing' };
    }
    return { ok: true, pem, source: 'pem' };
  }

  const filePath = input.filePathFromEnv!.trim();
  const readFile = input.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  try {
    const contents = readFile(filePath).replace(/\\n/g, '\n').trim();
    if (!contents) {
      return { ok: false, reason: 'file_empty' };
    }
    return { ok: true, pem: contents, source: 'file' };
  } catch {
    return { ok: false, reason: 'file_unreadable' };
  }
}

/** Mensajes 503 — sin PEM, path, URL ni token. */
export function manifestPrivateKeyConfigMessage(
  reason: 'missing' | 'both' | 'file_unreadable' | 'file_empty' | undefined,
): string {
  switch (reason) {
    case 'both':
      return 'OTA firmado mal configurado: definir solo una de OTA_MANIFEST_PRIVATE_KEY_PEM u OTA_MANIFEST_PRIVATE_KEY_FILE';
    case 'file_unreadable':
      return 'OTA firmado no configurado: no se pudo leer OTA_MANIFEST_PRIVATE_KEY_FILE';
    case 'file_empty':
      return 'OTA firmado no configurado: OTA_MANIFEST_PRIVATE_KEY_FILE está vacío';
    case 'missing':
    default:
      return 'OTA firmado no configurado: falta OTA_MANIFEST_PRIVATE_KEY_PEM u OTA_MANIFEST_PRIVATE_KEY_FILE';
  }
}
