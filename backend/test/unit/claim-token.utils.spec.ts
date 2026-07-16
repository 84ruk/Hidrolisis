import {
  buildCanonicalV1,
  hashClaimToken,
  isClaimSecretConfigured,
  isClaimSecretStrictValid,
  parseClaimToken,
  signClaimTokenV0,
  signClaimV1,
  verifyClaimSignatureV0,
  verifyClaimV1,
} from '../../src/provision/claim-token.utils';

describe('claim-token.utils F3A', () => {
  const secret16 = 'test-claim-secret-min-16-chars';
  const secret32 = 'test-claim-secret-minimum-32-chars!!';

  it('hashClaimToken es determinista', () => {
    expect(hashClaimToken('ABCD1234')).toBe(hashClaimToken('ABCD1234'));
  });

  it('buildCanonicalV1 es UTF-8 exacto sin newline final', () => {
    const buf = buildCanonicalV1({
      rawToken: 'ABCD2345',
      deviceId: 'reactor-001',
      boundMac: 'AA:BB:CC:DD:EE:FF',
      expiresAtUnix: 1710000000,
    });
    expect(buf.toString('utf8')).toBe(
      'v1\nrawToken=ABCD2345\ndeviceId=reactor-001\nboundMac=AA:BB:CC:DD:EE:FF\nexpiresAt=1710000000',
    );
    expect(buf[buf.length - 1]).not.toBe(0x0a);
  });

  it('parseClaimToken acepta legacy (upper interno)', () => {
    expect(parseClaimToken('abcd1234')).toEqual({
      kind: 'legacy',
      rawToken: 'ABCD1234',
      signature: null,
    });
  });

  it('parseClaimToken acepta v0', () => {
    const signed = signClaimTokenV0('ABCD1234', secret16, 'AA:BB:CC:DD:EE:FF');
    const parsed = parseClaimToken(signed);
    expect(parsed?.kind).toBe('v0');
    expect(parsed?.rawToken).toBe('ABCD1234');
    expect(parsed?.signature).toHaveLength(16);
  });

  it('parseClaimToken acepta v1 sin alterar case de firma', () => {
    const wire = signClaimV1(
      'ABCD2345',
      secret32,
      'reactor-001',
      'AA:BB:CC:DD:EE:FF',
      1710000000,
    );
    const parsed = parseClaimToken(`  ${wire}  `);
    expect(parsed?.kind).toBe('v1');
    expect(parsed?.rawToken).toBe('ABCD2345');
    expect(wire.endsWith(parsed!.signature!)).toBe(true);
  });

  it('sign/verify v1 roundtrip', () => {
    const wire = signClaimV1(
      'ABCD2345',
      secret32,
      'reactor-001',
      'aa:bb:cc:dd:ee:ff',
      1710000000,
    );
    const parsed = parseClaimToken(wire)!;
    expect(
      verifyClaimV1(
        parsed.rawToken,
        parsed.signature!,
        secret32,
        'reactor-001',
        'AA:BB:CC:DD:EE:FF',
        1710000000,
      ),
    ).toBe(true);
  });

  it('Base64URL inválido o longitud distinta falla verify', () => {
    expect(
      verifyClaimV1(
        'ABCD2345',
        '!!!!!!!!!!!!!!!!!!!!!!',
        secret32,
        'reactor-001',
        'AA:BB:CC:DD:EE:FF',
        1710000000,
      ),
    ).toBe(false);
    expect(
      verifyClaimV1(
        'ABCD2345',
        'short',
        secret32,
        'reactor-001',
        'AA:BB:CC:DD:EE:FF',
        1710000000,
      ),
    ).toBe(false);
  });

  it('alterar solo case de la firma Base64URL invalida', () => {
    const wire = signClaimV1(
      'ABCD2345',
      secret32,
      'reactor-001',
      'AA:BB:CC:DD:EE:FF',
      1710000000,
    );
    const parsed = parseClaimToken(wire)!;
    const flipped = parsed.signature!.replace(/[a-zA-Z]/g, (c) =>
      c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase(),
    );
    if (flipped === parsed.signature) {
      // firma sin letras — forzar cambio de un char válido
      expect(verifyClaimV1(
        parsed.rawToken,
        parsed.signature!.slice(0, -1) + (parsed.signature!.endsWith('A') ? 'B' : 'A'),
        secret32,
        'reactor-001',
        'AA:BB:CC:DD:EE:FF',
        1710000000,
      )).toBe(false);
    } else {
      expect(
        verifyClaimV1(
          parsed.rawToken,
          flipped,
          secret32,
          'reactor-001',
          'AA:BB:CC:DD:EE:FF',
          1710000000,
        ),
      ).toBe(false);
    }
  });

  it('verifyClaimSignatureV0 valida MAC binding', () => {
    const sig = signClaimTokenV0('ABCD1234', secret16, 'AA:BB:CC:DD:EE:FF').split('.')[1];
    expect(verifyClaimSignatureV0('ABCD1234', sig, secret16, 'AA:BB:CC:DD:EE:FF')).toBe(true);
    expect(verifyClaimSignatureV0('ABCD1234', sig, secret16, '11:22:33:44:55:66')).toBe(false);
  });

  it('isClaimSecretConfigured / strict length', () => {
    expect(isClaimSecretConfigured(undefined)).toBe(false);
    expect(isClaimSecretConfigured('short')).toBe(false);
    expect(isClaimSecretConfigured(secret16)).toBe(true);
    expect(isClaimSecretStrictValid(secret16)).toBe(false);
    expect(isClaimSecretStrictValid(secret32)).toBe(true);
  });

  it('rechaza formatos inválidos', () => {
    expect(parseClaimToken('SHORT')).toBeNull();
    expect(parseClaimToken('ABCD1234.ZZZ')).toBeNull();
    expect(parseClaimToken('v1.SHORT.aaaaaaaaaaaaaaaaaaaaaa')).toBeNull();
  });
});
