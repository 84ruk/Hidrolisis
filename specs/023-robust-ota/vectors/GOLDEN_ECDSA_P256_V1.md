# Golden vector — ECDSA P-256 / SHA-256 (TEST-ONLY)

**ADR:** [ADR-B1-crypto-boot-and-canonical-manifest.md](../ADR-B1-crypto-boot-and-canonical-manifest.md)
**Purpose:** Vector público para **verify** cruzado Node ↔ mbedTLS.
**WARNING:** La clave pública es **TEST-ONLY**. Nunca usar en producción, factory ni devices reales.
**No incluye clave privada.** Para firmar en tests, usar fixture local/efímero **excluido de Git**.

### Semántica del golden

Este vector comprueba que `verify(material, signature, publicKey) === true`.
**No** exige que Node (u otro firmante) reproduzca **exactamente** los mismos bytes de firma: ECDSA puede producir firmas válidas distintas para el mismo material (k no determinista). Re-firmar el material y comparar hex de firma byte-a-byte es un test **incorrecto**.

---

## Canonical material (UTF-8, including final newline)

```text
schemaVersion=1
keyId=root-test-1
target=esp32-s3-devkitc-1
channel=stable
version=1.2.0
versionInt=10200
updateId=01jqtest000000000000000000
deviceId=reactor-golden-001
artifactRef=fw:sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
sizeBytes=1234567
sha256=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
issuedAt=2026-07-18T18:00:00.000Z
expiresAt=2026-07-18T18:15:00.000Z
```

### Material as hex (UTF-8 bytes)

```text
736368656d6156657273696f6e3d310a6b657949643d726f6f742d746573742d310a7461726765743d65737033322d73332d6465766b6974632d310a6368616e6e656c3d737461626c650a76657273696f6e3d312e322e300a76657273696f6e496e743d31303230300a75706461746549643d30316a71746573743030303030303030303030303030303030300a64657669636549643d72656163746f722d676f6c64656e2d3030310a61727469666163745265663d66773a7368613235363a303132333435363738396162636465663031323334353637383961626364656630313233343536373839616263646566303132333435363738396162636465660a73697a6542797465733d313233343536370a7368613235363d303132333435363738396162636465663031323334353637383961626364656630313233343536373839616263646566303132333435363738396162636465660a69737375656441743d323032362d30372d31385431383a30303a30302e3030305a0a6578706972657341743d323032362d30372d31385431383a31353a30302e3030305a0a
```

---

## Signature (DER ASN.1, hex lowercase)

```text
30450221008a2a61aa9d21b00c192d67726099ebb754e112852141df207b609fd2e8fa40ec0220766feb2787c2b48803a090492a0b279d7b41b17628d7c48badc1390fa6f28517
```

Una firma ECDSA-SHA256 válida sobre el material anterior (DER). Otras firmas válidas del mismo material pueden diferir en bytes.

---

## Public key (SPKI PEM) — TEST-ONLY

```text
-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEKQ31h3yYVVBtDmvGNa+xF69+hf2I
IoUfKoLc2/XK7Olk8VY9zQu844NlLKo8oUjvXp3giAppO56BoaA54go0Fg==
-----END PUBLIC KEY-----
```

---

## Required negative cases (must fail verify)

1. Flip one bit / char in `deviceId` line → signature invalid.
2. Change `sha256` hex by one nibble → invalid.
3. Change `versionInt` to `10199` → invalid.
4. Change `expiresAt` → invalid.
5. Truncate final newline of material → invalid.
6. Uppercase the signature hex → reject at parse policy (canonical form is lowercase).

---

## Cross-check checklist

- [x] Node: `verify('sha256', materialUtf8, publicKey, derSig)` → true (no re-sign equality check). — `ota-manifest.spec.ts`
- [x] mbedTLS (host/native lab): parse SPKI, SHA-256 del material, verify DER → success. — `test_ota_manifest_verify`
- [x] Same negatives fail on both stacks.

Until the mbedTLS box is checked, B1 **implementation** of device verify MUST NOT merge.
