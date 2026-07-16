import {
  computeClaimSignature,
  hashClaimToken,
  isClaimSecretConfigured,
  parseClaimToken,
  signClaimToken,
  verifyClaimSignature,
} from '../../src/provision/claim-token.utils';

describe('claim-token.utils', () => {
  const secret = 'test-claim-secret-min-16-chars';

  it('hashClaimToken es determinista', () => {
    expect(hashClaimToken('ABCD1234')).toBe(hashClaimToken('ABCD1234'));
  });

  it('parseClaimToken acepta legacy de 8 caracteres', () => {
    expect(parseClaimToken('abcd1234')).toEqual({
      rawToken: 'ABCD1234',
      signature: null,
    });
  });

  it('parseClaimToken acepta token firmado', () => {
    const signed = signClaimToken('ABCD1234', secret, 'AA:BB:CC:DD:EE:FF');
    const parsed = parseClaimToken(signed);
    expect(parsed?.rawToken).toBe('ABCD1234');
    expect(parsed?.signature).toHaveLength(16);
  });

  it('rechaza formatos inválidos', () => {
    expect(parseClaimToken('SHORT')).toBeNull();
    expect(parseClaimToken('ABCD1234.ZZZ')).toBeNull();
    expect(parseClaimToken('ABCD1234.123')).toBeNull();
  });

  it('verifyClaimSignature valida MAC binding', () => {
    const sig = computeClaimSignature('ABCD1234', secret, 'AA:BB:CC:DD:EE:FF');
    expect(verifyClaimSignature('ABCD1234', sig, secret, 'AA:BB:CC:DD:EE:FF')).toBe(true);
    expect(verifyClaimSignature('ABCD1234', sig, secret, '11:22:33:44:55:66')).toBe(false);
  });

  it('isClaimSecretConfigured requiere mínimo 16 caracteres', () => {
    expect(isClaimSecretConfigured(undefined)).toBe(false);
    expect(isClaimSecretConfigured('')).toBe(false);
    expect(isClaimSecretConfigured('short')).toBe(false);
    expect(isClaimSecretConfigured(secret)).toBe(true);
  });
});
