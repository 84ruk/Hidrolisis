import { readFileSync } from 'fs';
import { join } from 'path';
import {
  assertArtifactRefMatchesSha256,
  artifactRefFromSha256,
  isDownloadHostAllowed,
} from '../../src/ota/ota-manifest.canonical';
import {
  generateEphemeralP256KeyPair,
  signOtaManifest,
  verifyOtaManifest,
} from '../../src/ota/ota-manifest.crypto';
import type { OtaManifestFields } from '../../src/ota/ota-manifest.canonical';

/**
 * Alineación lab: la pubkey embebida en firmware (OtaRootPublicKey.h)
 * debe poder verificar firmas hechas con una privada del mismo par.
 * Aquí: extrae PEM del header y exige que coincida con el golden público
 * del vector (estado default del repo). Si rotas claves lab, actualiza
 * ambos y este test / el golden según LAB_KEY_ALIGNMENT.md.
 */
describe('ota-manifest lab alignment (T030)', () => {
  const rootHeader = readFileSync(
    join(__dirname, '../../../firmware/src/ota/OtaRootPublicKey.h'),
    'utf8',
  );
  const goldenMd = readFileSync(
    join(
      __dirname,
      '../../../specs/023-robust-ota/vectors/GOLDEN_ECDSA_P256_V1.md',
    ),
    'utf8',
  );

  function extractPemFromHeader(src: string): string {
    const lines = [...src.matchAll(/"([^"]*)\\n"/g)].map((m) => m[1]);
    expect(lines.length).toBeGreaterThan(2);
    return lines.join('\n') + '\n';
  }

  function extractGoldenPub(md: string): string {
    const idx = md.indexOf('## Public key');
    const after = md.slice(idx);
    const start = after.indexOf('\n', after.indexOf('```')) + 1;
    const end = after.indexOf('```', start);
    return after.slice(start, end).trim() + '\n';
  }

  it('OtaRootPublicKey.h coincide con pubkey golden TEST (default repo)', () => {
    const embedded = extractPemFromHeader(rootHeader);
    const golden = extractGoldenPub(goldenMd);
    expect(embedded.replace(/\s+/g, '')).toBe(golden.replace(/\s+/g, ''));
  });

  it('artifactRef MUST equal fw:sha256: + sha256', () => {
    const sha =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    expect(assertArtifactRefMatchesSha256(artifactRefFromSha256(sha), sha)).toBe(
      true,
    );
    expect(assertArtifactRefMatchesSha256('fw:sha256:deadbeef', sha)).toBe(
      false,
    );
  });

  it('download host allowlist fail-closed', () => {
    expect(
      isDownloadHostAllowed('http://localhost:3001/ota/download/x', 'localhost', {
        requireHttps: false,
      }),
    ).toBe(true);
    expect(
      isDownloadHostAllowed('https://evil.example/x', 'localhost', {
        requireHttps: true,
      }),
    ).toBe(false);
    expect(
      isDownloadHostAllowed('https://localhost/x', '', { requireHttps: true }),
    ).toBe(false);
  });

  it('efímero: firma backend verificable (par alineado)', () => {
    const eph = generateEphemeralP256KeyPair();
    const fields: OtaManifestFields = {
      schemaVersion: 1,
      keyId: 'root-lab',
      target: 'esp32-s3-devkitc-1',
      channel: 'stable',
      version: '1.2.0',
      versionInt: 10200,
      updateId: 'upd-lab',
      deviceId: 'reactor-lab-001',
      artifactRef: artifactRefFromSha256(
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      ),
      sizeBytes: 100,
      sha256:
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      issuedAt: '2026-07-19T12:00:00.000Z',
      expiresAt: '2026-07-19T12:15:00.000Z',
    };
    const { signature } = signOtaManifest(fields, eph.privateKeyPem);
    expect(verifyOtaManifest(fields, signature, eph.publicKeyPem)).toBe(true);
    expect(verifyOtaManifest(fields, signature, extractPemFromHeader(rootHeader))).toBe(
      false,
    );
  });
});
