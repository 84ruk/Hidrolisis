/**
 * Contenido canónico del trigger MQTT OTA (plaintext en memoria / wire).
 * En DB solo se persiste cifrado (AES-GCM) — ver sealed-secret.ts.
 *
 * Incluye secreto: `url` = `${baseUrl}/ota/download/${plainToken}`.
 * El manifest firmado NO incluye url/token; van en el envelope MQTT.
 */
export type OtaTriggerPayloadPlain = {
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
  signature: string;
  /** URL con token de descarga en claro — NUNCA persistir sin sellar. */
  url: string;
};

export function parseOtaTriggerPayloadPlain(json: string): OtaTriggerPayloadPlain {
  const parsed = JSON.parse(json) as Partial<OtaTriggerPayloadPlain>;
  if (
    typeof parsed.updateId !== 'string' ||
    typeof parsed.url !== 'string' ||
    typeof parsed.expiresAt !== 'string' ||
    typeof parsed.signature !== 'string'
  ) {
    throw new Error('ota_trigger_payload_invalid');
  }
  return parsed as OtaTriggerPayloadPlain;
}

export function isManifestExpired(
  expiresAtIso: string,
  now: Date = new Date(),
): boolean {
  const exp = Date.parse(expiresAtIso);
  if (Number.isNaN(exp)) {
    return true;
  }
  return now.getTime() >= exp;
}
