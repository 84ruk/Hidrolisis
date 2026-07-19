import {
  manifestPrivateKeyConfigMessage,
  resolveManifestPrivateKeyPem,
} from '../../src/ota/ota-manifest-private-key';

describe('resolveManifestPrivateKeyPem (023-B2a)', () => {
  const samplePem = 'PKCS8_PLACEHOLDER_LINE_1\nPKCS8_PLACEHOLDER_LINE_2';

  it('acepta solo PEM', () => {
    const r = resolveManifestPrivateKeyPem({
      pemFromEnv: samplePem,
      filePathFromEnv: undefined,
    });
    expect(r).toEqual({ ok: true, pem: samplePem, source: 'pem' });
  });

  it('acepta solo FILE', () => {
    const r = resolveManifestPrivateKeyPem({
      pemFromEnv: undefined,
      filePathFromEnv: '/tmp/manifest-key.pem',
      readFile: () => samplePem,
    });
    expect(r).toEqual({ ok: true, pem: samplePem, source: 'file' });
  });

  it('trata PEM y FILE vacíos / whitespace como no configurados', () => {
    expect(
      resolveManifestPrivateKeyPem({
        pemFromEnv: '   ',
        filePathFromEnv: '\t',
      }),
    ).toEqual({ ok: false, reason: 'missing' });
  });

  it('PEM vacío + FILE válido = solo FILE (vacío no cuenta)', () => {
    const r = resolveManifestPrivateKeyPem({
      pemFromEnv: '',
      filePathFromEnv: '/tmp/manifest-key.pem',
      readFile: () => samplePem,
    });
    expect(r).toEqual({ ok: true, pem: samplePem, source: 'file' });
  });

  it('normaliza \\n escapados en PEM', () => {
    const r = resolveManifestPrivateKeyPem({
      pemFromEnv: 'LINE1\\nLINE2\\nLINE3',
      filePathFromEnv: '',
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.pem).toContain('\n');
      expect(r.pem).not.toContain('\\n');
    }
  });

  it('rechaza ambas definidas', () => {
    const r = resolveManifestPrivateKeyPem({
      pemFromEnv: samplePem,
      filePathFromEnv: '/tmp/manifest-key.pem',
      readFile: () => samplePem,
    });
    expect(r).toEqual({ ok: false, reason: 'both' });
  });

  it('rechaza ninguna definida', () => {
    expect(
      resolveManifestPrivateKeyPem({
        pemFromEnv: '  ',
        filePathFromEnv: '',
      }),
    ).toEqual({ ok: false, reason: 'missing' });
  });

  it('rechaza archivo vacío', () => {
    const r = resolveManifestPrivateKeyPem({
      pemFromEnv: undefined,
      filePathFromEnv: '/tmp/manifest-key.pem',
      readFile: () => '   ',
    });
    expect(r).toEqual({ ok: false, reason: 'file_empty' });
  });

  it('rechaza archivo ilegible sin filtrar path en el resultado', () => {
    const r = resolveManifestPrivateKeyPem({
      pemFromEnv: undefined,
      filePathFromEnv: '/tmp/manifest-key.pem',
      readFile: () => {
        throw new Error('ENOENT');
      },
    });
    expect(r).toEqual({ ok: false, reason: 'file_unreadable' });
  });

  it('mensajes 503 no contienen PEM, path, URL ni token', () => {
    const reasons = [
      'missing',
      'both',
      'file_unreadable',
      'file_empty',
      undefined,
    ] as const;
    const bannedPemMarker = ['BEGIN', 'PRIVATE'].join(' ');
    for (const reason of reasons) {
      const msg = manifestPrivateKeyConfigMessage(reason);
      expect(msg.includes(bannedPemMarker)).toBe(false);
      expect(msg).not.toMatch(/\/tmp\//i);
      expect(msg).not.toMatch(/https?:\/\//i);
      expect(msg).not.toMatch(/\btoken\b/i);
      expect(msg.length).toBeGreaterThan(10);
    }
  });
});
