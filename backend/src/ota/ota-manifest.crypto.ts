/**
 * Firma / verify ECDSA P-256 + SHA-256 (ADR-B1) — node:crypto, sin deps nuevas.
 * Encoding firma: DER ASN.1 hex minúscula.
 */

import {
  createPrivateKey,
  createPublicKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  type KeyObject,
} from 'crypto';
import {
  buildCanonicalManifestMaterial,
  type OtaManifestFields,
} from './ota-manifest.canonical';

export function isLowerHex(hex: string): boolean {
  return /^[0-9a-f]*$/.test(hex) && hex.length % 2 === 0;
}

export function signCanonicalMaterial(
  materialUtf8: string,
  privateKeyPem: string,
): string {
  const key = createPrivateKey(privateKeyPem);
  const signer = createSign('SHA256');
  signer.update(materialUtf8, 'utf8');
  signer.end();
  return signer.sign(key).toString('hex');
}

export function verifyCanonicalMaterial(
  materialUtf8: string,
  signatureDerHex: string,
  publicKeyPem: string,
): boolean {
  if (!isLowerHex(signatureDerHex)) {
    return false;
  }
  const key = createPublicKey(publicKeyPem);
  const verifier = createVerify('SHA256');
  verifier.update(materialUtf8, 'utf8');
  verifier.end();
  return verifier.verify(key, Buffer.from(signatureDerHex, 'hex'));
}

export function signOtaManifest(
  fields: OtaManifestFields,
  privateKeyPem: string,
): { material: string; signature: string } {
  const material = buildCanonicalManifestMaterial(fields);
  const signature = signCanonicalMaterial(material, privateKeyPem);
  return { material, signature };
}

export function verifyOtaManifest(
  fields: OtaManifestFields,
  signatureDerHex: string,
  publicKeyPem: string,
): boolean {
  const material = buildCanonicalManifestMaterial(fields);
  return verifyCanonicalMaterial(material, signatureDerHex, publicKeyPem);
}

/** Par efímero solo para tests (no persistir / no commitear). */
export function generateEphemeralP256KeyPair(): {
  privateKeyPem: string;
  publicKeyPem: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
} {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  return {
    privateKey,
    publicKey,
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}
