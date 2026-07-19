/**
 * Manifest OTA canónico (023 ADR-B1 §3) — puro, sin I/O.
 * Orden fijo de campos; signature fuera del material.
 */

export const OTA_MANIFEST_FIELD_ORDER = [
  'schemaVersion',
  'keyId',
  'target',
  'channel',
  'version',
  'versionInt',
  'updateId',
  'deviceId',
  'artifactRef',
  'sizeBytes',
  'sha256',
  'issuedAt',
  'expiresAt',
] as const;

export type OtaManifestField = (typeof OTA_MANIFEST_FIELD_ORDER)[number];

export type OtaManifestFields = {
  schemaVersion: number;
  keyId: string;
  target: string;
  channel: string;
  version: string;
  versionInt: number;
  updateId: string;
  deviceId: string;
  artifactRef: string;
  sizeBytes: number;
  sha256: string;
  issuedAt: string;
  expiresAt: string;
};

export function artifactRefFromSha256(sha256: string): string {
  return `fw:sha256:${sha256.toLowerCase()}`;
}

/** MUST: artifactRef === "fw:sha256:" + sha256 (minúscula). */
export function assertArtifactRefMatchesSha256(
  artifactRef: string,
  sha256: string,
): boolean {
  return artifactRef === artifactRefFromSha256(sha256);
}

/** Host de URL http(s); null si inválida. */
export function extractDownloadUrlHost(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Allowlist CSV fail-closed. En producción el caller debe exigir https.
 */
export function isDownloadHostAllowed(
  url: string,
  allowlistCsv: string,
  opts: { requireHttps?: boolean } = {},
): boolean {
  const requireHttps = opts.requireHttps ?? false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (requireHttps && parsed.protocol !== 'https:') return false;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  const allowed = allowlistCsv
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) return false;
  return allowed.includes(host);
}

/** ISO-8601 UTC con milisegundos y `Z` (ADR-B1 §3.2). */
export function toManifestTimestamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, (m) => m); // already ms+Z from toISOString
}

export function buildCanonicalManifestMaterial(fields: OtaManifestFields): string {
  const lines = OTA_MANIFEST_FIELD_ORDER.map((name) => {
    const value = fields[name];
    if (value === undefined || value === null || value === '') {
      throw new Error(`Campo manifest obligatorio ausente: ${name}`);
    }
    if (name === 'sha256') {
      const hex = String(value).toLowerCase();
      if (hex !== String(value)) {
        throw new Error('sha256 debe ser hex minúscula');
      }
      return `${name}=${hex}`;
    }
    if (
      name === 'schemaVersion' ||
      name === 'versionInt' ||
      name === 'sizeBytes'
    ) {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0) {
        throw new Error(`${name} debe ser entero no negativo`);
      }
      // Decimal sin ceros a la izquierda (excepto 0).
      return `${name}=${n.toString(10)}`;
    }
    return `${name}=${String(value)}`;
  });
  return `${lines.join('\n')}\n`;
}

/** Anti-rollback: versionInt entrante debe ser estrictamente superior. */
export function isVersionIntStrictlyNewer(
  incomingVersionInt: number,
  confirmedVersionInt: number,
): boolean {
  return (
    Number.isInteger(incomingVersionInt) &&
    Number.isInteger(confirmedVersionInt) &&
    incomingVersionInt > confirmedVersionInt
  );
}
