import { readFileSync } from 'fs';
import { join } from 'path';
import {
  artifactRefFromSha256,
  buildCanonicalManifestMaterial,
  isVersionIntStrictlyNewer,
  type OtaManifestFields,
} from '../../src/ota/ota-manifest.canonical';
import {
  generateEphemeralP256KeyPair,
  isLowerHex,
  signCanonicalMaterial,
  signOtaManifest,
  verifyCanonicalMaterial,
  verifyOtaManifest,
} from '../../src/ota/ota-manifest.crypto';

/** Extrae bloque fenced del golden ADR (TEST-ONLY). */
function extractGoldenSection(md: string, heading: string): string {
  const idx = md.indexOf(heading);
  expect(idx).toBeGreaterThanOrEqual(0);
  const after = md.slice(idx);
  const fence = after.indexOf('```');
  expect(fence).toBeGreaterThanOrEqual(0);
  const start = after.indexOf('\n', fence) + 1;
  const end = after.indexOf('```', start);
  return after.slice(start, end).trim();
}

const goldenPath = join(
  __dirname,
  '../../../specs/023-robust-ota/vectors/GOLDEN_ECDSA_P256_V1.md',
);

describe('ota-manifest (023 T031 / ADR-B1)', () => {
  const goldenMd = readFileSync(goldenPath, 'utf8');
  const goldenMaterial = extractGoldenSection(goldenMd, '## Canonical material');
  // Prefer text block (first ```text after heading) — extractGoldenSection gets first fence
  // which for "Canonical material" is the text block. Good.
  const goldenSig = extractGoldenSection(goldenMd, '## Signature');
  const goldenPub = extractGoldenSection(goldenMd, '## Public key');

  const goldenFields: OtaManifestFields = {
    schemaVersion: 1,
    keyId: 'root-test-1',
    target: 'esp32-s3-devkitc-1',
    channel: 'stable',
    version: '1.2.0',
    versionInt: 10200,
    updateId: '01jqtest000000000000000000',
    deviceId: 'reactor-golden-001',
    artifactRef:
      'fw:sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    sizeBytes: 1234567,
    sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    issuedAt: '2026-07-18T18:00:00.000Z',
    expiresAt: '2026-07-18T18:15:00.000Z',
  };

  it('serializa material canónico idéntico al golden', () => {
    const normalized = goldenMaterial.endsWith('\n')
      ? goldenMaterial
      : `${goldenMaterial}\n`;
    expect(buildCanonicalManifestMaterial(goldenFields)).toBe(normalized);
  });

  it('verify golden (Node) — no igualdad de firma re-generada', () => {
    const material = buildCanonicalManifestMaterial(goldenFields);
    expect(verifyCanonicalMaterial(material, goldenSig, goldenPub)).toBe(true);
    // Re-firmar produce otra firma válida ≠ bytes del golden
    const eph = generateEphemeralP256KeyPair();
    const otherSig = signCanonicalMaterial(material, eph.privateKeyPem);
    expect(otherSig).not.toBe(goldenSig);
    expect(verifyCanonicalMaterial(material, otherSig, eph.publicKeyPem)).toBe(
      true,
    );
  });

  it('rechaza mutación deviceId', () => {
    const mutated = buildCanonicalManifestMaterial({
      ...goldenFields,
      deviceId: 'Reactor-golden-001',
    });
    expect(verifyCanonicalMaterial(mutated, goldenSig, goldenPub)).toBe(false);
  });

  it('rechaza mutación sha256 (hash mismatch de manifest)', () => {
    const mutated = buildCanonicalManifestMaterial({
      ...goldenFields,
      sha256: 'f123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    });
    expect(verifyCanonicalMaterial(mutated, goldenSig, goldenPub)).toBe(false);
  });

  it('rechaza mutación versionInt', () => {
    const mutated = buildCanonicalManifestMaterial({
      ...goldenFields,
      versionInt: 10199,
    });
    expect(verifyCanonicalMaterial(mutated, goldenSig, goldenPub)).toBe(false);
  });

  it('rechaza truncar newline final', () => {
    const material = buildCanonicalManifestMaterial(goldenFields);
    expect(
      verifyCanonicalMaterial(material.slice(0, -1), goldenSig, goldenPub),
    ).toBe(false);
  });

  it('rechaza signature hex en mayúsculas (política canónica)', () => {
    expect(isLowerHex(goldenSig.toUpperCase())).toBe(false);
    expect(
      verifyCanonicalMaterial(
        buildCanonicalManifestMaterial(goldenFields),
        goldenSig.toUpperCase(),
        goldenPub,
      ),
    ).toBe(false);
  });

  it('sign/verify roundtrip con clave efímera', () => {
    const eph = generateEphemeralP256KeyPair();
    const { signature } = signOtaManifest(goldenFields, eph.privateKeyPem);
    expect(verifyOtaManifest(goldenFields, signature, eph.publicKeyPem)).toBe(
      true,
    );
  });

  it('anti-rollback: versionInt no superior → reject', () => {
    expect(isVersionIntStrictlyNewer(10200, 10200)).toBe(false);
    expect(isVersionIntStrictlyNewer(10199, 10200)).toBe(false);
    expect(isVersionIntStrictlyNewer(10201, 10200)).toBe(true);
  });

  it('artifactRef estable desde sha256', () => {
    expect(artifactRefFromSha256(goldenFields.sha256)).toBe(
      goldenFields.artifactRef,
    );
  });
});
