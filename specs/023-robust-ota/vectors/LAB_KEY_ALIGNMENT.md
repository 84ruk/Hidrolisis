# Lab key alignment — pubkey firmware ↔ privada backend (023 T030 / B2a)

**Purpose:** comprobar que la raíz embebida en firmware verifica firmas del
backend de laboratorio **sin** commitear la clave privada.

**WARNING:** claves TEST-ONLY. Nunca producción / factory / devices de campo.

## Layout B2a (opción B — nombre de header distinto)

| Pieza | Ubicación | Git |
|-------|-----------|-----|
| Pubkey golden TEST | `firmware/src/ota/OtaRootPublicKey.h` (`OTA_ROOT_KEY_IS_GOLDEN_TEST`) | versionado; **prohibida en prod** |
| Provider | `firmware/src/ota/OtaRootPublicKeyProvider.h` | versionado |
| Pubkey lab | `secrets/lab_ota/OtaRootPublicKey.lab.h` | **ignorado**; solo `env:lab_ota_signed` |
| Ejemplo lab | `secrets/lab_ota/OtaRootPublicKey.lab.h.example` | versionado |
| Privada lab PKCS8 | ruta local (p.ej. `secrets/lab_ota/manifest-pkcs8.pem`) | **ignorado** |
| Prod firmado | `OTA_PROD_SIGNED` + `OtaRootPublicKey.prod.h` | fuera de lab; sin eso → `signed_ota_disabled` |

Firmware lab:

```bash
cp secrets/lab_ota/OtaRootPublicKey.lab.h.example \
   secrets/lab_ota/OtaRootPublicKey.lab.h
# pegar SPKI lab en el .lab.h
pio run -e lab_ota_signed
```

- `lab_ota_signed` define `BUILD_ENV_LAB=1` + `OTA_LAB_SIGNED=1` (no `BUILD_ENV_DEV`).
- Sin `.lab.h` → fallo de `#include <OtaRootPublicKey.lab.h>`.
- `OTA_LAB_SIGNED` + `BUILD_ENV_PROD` → `#error`.

## Procedimiento (generar par — local, no en este slice si aún no)

```bash
openssl ecparam -name prime256v1 -genkey -noout -out /tmp/ota-lab.key.pem
openssl pkcs8 -topk8 -nocrypt -in /tmp/ota-lab.key.pem -out secrets/lab_ota/manifest-pkcs8.pem
openssl ec -in /tmp/ota-lab.key.pem -pubout -out /tmp/ota-lab-pub.pem
# Convertir /tmp/ota-lab-pub.pem → string C en OtaRootPublicKey.lab.h
rm -f /tmp/ota-lab.key.pem
```

## Backend — privada (mutuamente exclusivo)

Preferido lab (archivo local; no “sourcear” PEM en shell ni versionar `.env` con privada):

```bash
# backend/.env (solo la ruta; el PEM no va en el valor)
OTA_MANIFEST_PRIVATE_KEY_FILE=/ruta/absoluta/o/relativa/manifest-pkcs8.pem
# NO definir OTA_MANIFEST_PRIVATE_KEY_PEM a la vez
OTA_MANIFEST_KEY_ID=root-lab-1
OTA_DOWNLOAD_HOST_ALLOWLIST=localhost,127.0.0.1
```

Alternativa (PEM en env, `\n` escapados) — solo una de las dos:

```bash
OTA_MANIFEST_PRIVATE_KEY_PEM="<PKCS8_con_\\n>"
```

Si faltan ambas o están ambas → deploy rechazado (`503`). Valores vacíos / whitespace cuentan como no configurados.

## Fingerprint (sin imprimir privada)

```bash
chmod +x scripts/ota-lab-key-fingerprint.sh
scripts/ota-lab-key-fingerprint.sh \
  --private secrets/lab_ota/manifest-pkcs8.pem \
  --public  /tmp/ota-lab-pub.pem
# align: OK
```

## Verificación unitaria

```bash
cd backend && npm run test:unit -- --testPathPattern='ota-manifest'
```

## Vector golden del repo

`GOLDEN_ECDSA_P256_V1.md` sigue siendo el vector **público** de verify cruzado
Node↔mbedTLS (`env:dev` / CI nativo). El par lab en `secrets/lab_ota/` es
independiente: alinea `.lab.h` ↔ `OTA_MANIFEST_PRIVATE_KEY_FILE` del entorno lab.
