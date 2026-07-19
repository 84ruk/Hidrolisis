# Lab key alignment — pubkey firmware ↔ privada backend (023 T030)

**Purpose:** comprobar que la raíz embebida en firmware verifica firmas del
backend de laboratorio **sin** commitear la clave privada.

**WARNING:** claves TEST-ONLY. Nunca producción / factory / devices de campo.

## Procedimiento

1. Generar par P-256 (local, gitignored):

```bash
openssl ecparam -name prime256v1 -genkey -noout -out /tmp/ota-lab.key.pem
openssl pkcs8 -topk8 -nocrypt -in /tmp/ota-lab.key.pem -out /tmp/ota-lab-pkcs8.pem
openssl ec -in /tmp/ota-lab.key.pem -pubout -out /tmp/ota-lab-pub.pem
```

2. Sustituir el PEM en `firmware/src/ota/OtaRootPublicKey.h` con el contenido de
   `/tmp/ota-lab-pub.pem` (mantener escapes `\n` del string C).

3. Exportar privada al backend (no Git):

```bash
# En backend/.env (una línea con \n escapados, o multilínea según loader)
OTA_MANIFEST_PRIVATE_KEY_PEM="$(awk 'NF {printf "%s\\n", $0}' /tmp/ota-lab-pkcs8.pem)"
OTA_MANIFEST_KEY_ID=root-lab-1
OTA_DOWNLOAD_HOST_ALLOWLIST=localhost,127.0.0.1
```

4. Verificar alineación:

```bash
# Unit: la pubkey del header firmware debe verificar un material firmado con la privada de env
cd backend && npm run test:unit -- --testPathPattern=ota-manifest-lab-alignment

# Native golden (vector público TEST del repo — distinto del par lab si rotaste):
cd firmware && pio test -e native -f test_ota_manifest_verify
```

5. Criterio PASS lab: deploy MQTT → device `signature_invalid` **no** aparece;
   status avanza a verifying/downloading tras firma OK.

## Vector golden del repo

`GOLDEN_ECDSA_P256_V1.md` sigue siendo el vector **público** de verify cruzado
Node↔mbedTLS. La pubkey en `OtaRootPublicKey.h` **debe** coincidir con la
privada usada en `OTA_MANIFEST_PRIVATE_KEY_PEM` del entorno lab. Si el header
aún contiene la pubkey golden, la privada lab **debe** ser la del mismo par
(no está en Git — recuperar solo desde vault/ops o regenerar ambos).
