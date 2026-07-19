# Lab run — OTA firmada (023 Phase 3 / B2a+) — 2026-07-19

**DUT:** ESP32-S3 `reactor-001` @ 192.168.0.14  
**Backend:** worktree `023-robust-ota` @ 192.168.0.15:3001  
**FW env:** `lab_ota_signed`  
**Claves:** `OTA_MANIFEST_PRIVATE_KEY_FILE` + `secrets/lab_ota/OtaRootPublicKey.lab.h` (gitignored)

## A) PASS — deploy firmado end-to-end (bin desalineado 1.0.0)

| Paso | Resultado |
|------|-----------|
| Firma ECDSA | `verifying` |
| Download HTTP LAN | 100% (`cdf6366` stack fix) |
| SHA-256 / apply / reboot | OK → `app1` `PENDING_VERIFY` → `VALID` |
| Remoto | `success` |

## B) PASS — versión embebida alineada `1.0.2` / `10002`

Práctica: `PLATFORMIO_BUILD_FLAGS='-DFIRMWARE_VERSION=\"1.0.2\" -DFIRMWARE_VERSION_INT=10002'`  
+ mismo `version`/`versionInt` en `POST /ota/upload`.

| Paso | Resultado |
|------|-----------|
| USB base `1.0.1`/`10001` | Boot OK |
| OTA → `1.0.2`/`10002` | Download 100%, SHA OK, apply |
| Post-boot | `ver=1.0.2 verInt=10002` `PENDING_VERIFY`→`VALID` |
| ConfirmedOtaState | `promovido versionInt=10002` `reconcile=1` |
| Backend | `CONFIRMED` / `boot_confirmed_local` |

**updateId:** `cmrs66nm600faqhgxld6zkm1l`

## C) PASS — firma inválida (fail-closed, sin flash)

Trigger MQTT firmado con **otra** PKCS8 (no la lab). Serial:

```text
[OTA] Trigger recibido (updateId: labneg00...)
[OTA] Firma inválida (status=5) — no se flashea
[OTA] Status publicado: error
```

Sin `Descarga` / `Update.begin` / `Progreso`.

## Hallazgos / fixes

1. `OTA_BASE_URL` debe ser LAN (`http://192.168.0.15:3001`), no `localhost`.
2. Ventana ISO: comparar a **segundos** (ms del backend vs `.000Z` del DUT).
3. HTTP OTA: no instanciar `WiFiClientSecure` en el path plano (panic).
4. `ConfirmedOtaState`: pending.manifest `versionInt` ≠ `FIRMWARE_VERSION_INT` del bin → bloqueo; heal si health OK en `PENDING_VERIFY`.
5. Shell: `PORT=` vacío en el entorno pisa el `.env` y rompe Joi (`PORT must be a number`) → arrancar con `PORT=3001` o `unset PORT`.

## Commits relacionados

- `ea661a6` lab key isolation (B2a)
- `cdf6366` download HTTP + ventana tiempo
- (siguiente) ConfirmedOtaState heal + bitácora
