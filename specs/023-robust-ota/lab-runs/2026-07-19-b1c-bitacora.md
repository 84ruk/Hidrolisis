# Bitácora laboratorio 023-B1c — rollback OTA ESP32-S3

Fecha (local): 2026-07-19  
Rama / commit: `023-robust-ota` @ `5c840f7`  
DUT: ESP32-S3 (USB `/dev/cu.usbmodem101`)  
MAC: `f4:12:fa:4a:78:d8`  
Cargas: relés sin carga / terminales desconectadas (lab)

## Flash

| Campo | Valor |
|-------|--------|
| `flash_id` size | **16 MB** (`Detected flash size: 16MB`) |
| Backup size | **16777216** bytes (`0x1000000`) — **no** 4 MB |
| Backup path | `firmware/lab_backup.bin` |
| SHA-256 backup | `23450a0b09539e7e3414d8b177c0053ed71430b80220b785d6761b0c8b02a066` |

## Imagen A (baseline)

| Campo | Valor |
|-------|--------|
| Env | `dev` |
| Versión serial | `1.0.0` / `verInt=10000` |
| Slot al upload | `running=app0` `addr=0x00010000` |
| Estado tras upload USB | `state=UNDEFINED` (aún **no** calificada) |

### Log relevante (post-upload B1c)

```text
[OTA] running=app0 addr=0x00010000 size=0x1e0000 state=UNDEFINED ver=1.0.0 verInt=10000
[NVS] kOkLoaded — config v7
```

## Calificación A (pendiente)

Objetivo antes de instalar B:

```text
A en ota_0 → candidata → PENDING_VERIFY → health OK → confirm → state=VALID
```

| Paso | Hecho | Evidencia serial |
|------|-------|------------------|
| Backup completo | ✅ | SHA `23450a0b…8b02a066` |
| Candidatar A (switch slot 0) | ✅ otatool OK (otadata reescrito) | serial: `app0` + `UNDEFINED` |
| Boot `PENDING_VERIFY` (slot 0) | ❌ | `state=UNDEFINED` |
| Escribir A en ota_1 + switch slot 1 | ✅ | serial: `running=app1 addr=0x001f0000` |
| Boot `PENDING_VERIFY` (slot 1) | ❌ | `state=UNDEFINED` (post-switch slot 1) |
| Health OK + confirm | ❌ no aplica (sin PENDING) | — |
| Verificar `VALID` | ❌ no alcanzado | — |

## Resultado final (corrida otatool-switch)

- [ ] `PASS_ROLLBACK`
- [x] `INCONCLUSIVE_TOOLCHAIN` — `otatool switch` cambia de slot pero **nunca** `PENDING_VERIFY` (`UNDEFINED`). Causa: switch solo toca `ota_seq`, no `esp_ota_set_boot_partition` / `NEW`.
- [ ] `FAIL_ROLLBACK`
- [ ] `ABORT_RECOVERED`

Notas corrida switch:
- Post-switch slot 0/1: `state=UNDEFINED`
- Backup 16 MB SHA `23450a0b…8b02a066` disponible.

## Siguiente corrida (candidatura in-device)

### Corrida candidate-serial (2026-07-19 ~09:52)

| Paso | Resultado | Evidencia |
|------|-----------|-----------|
| `LAB_OTA_CANDIDATE` | ✅ | `running=app0 → target=app1` + `set_boot` OK + reboot |
| Boot en `app1` | ✅ | `running=app1 addr=0x001f0000` |
| `state=PENDING_VERIFY` | ❌ | **`state=VALID`** al primer log (antes de health/confirm) |
| Health + confirm path | ❌ no entró | sin mensajes PENDING / markBootValid |

**Veredicto:** candidatura in-device **sí** cambia de slot; la máquina **NEW→PENDING_VERIFY no se observó**. Sigue **no instalar B**. Clasificación: `INCONCLUSIVE_TOOLCHAIN` (bootloader/otadata), no fallo de health.

Nota: `ver=esp-idf: v4.4.7…` en el log de candidata es `esp_app_desc.version` (Arduino/IDF), no `FIRMWARE_VERSION`.

### Corrida con post_set (tras FW diagnóstico)

| Gate | Resultado | Evidencia |
|------|-----------|-----------|
| App `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE` | ✅ | log: `=1 (bootloader en flash puede diferir)` |
| `pre_set target` | UNDEFINED | `raw=0xffffffff` |
| **`post_set target=NEW`** | ✅ | `state=NEW (raw=0x0)` — API OK |
| Boot `PENDING_VERIFY` | ❌ | **`state=VALID`** de inmediato (sin health/confirm en ese boot) |

**Conclusión:** el fallo está **después** de `set_boot`: el **bootloader en flash no promueve NEW→PENDING_VERIFY** (o no es el bootloader con rollback del package). No instalar B.

### Corrida post `pio upload` (reescribe bootloader 0x0) + candidate

| Gate | Resultado | Evidencia |
|------|-----------|-----------|
| `post_set=NEW` | ✅ | `raw=0x0` |
| Boot `PENDING_VERIFY` | ❌ | `state=VALID` de nuevo |

`pio upload` ya flashea bootloader+partitions+otadata+app0; reflash del mismo `bootloader.bin` del package **no cambia** el resultado.

## Corrección de causa (post-análisis)

El veredicto “bootloader no promueve NEW→PENDING” fue **incorrecto**.

Arduino `initArduino()` (con `CONFIG_APP_ROLLBACK_ENABLE`) ve `PENDING_VERIFY` y llama `verifyOta()`→`true` → `mark_app_valid` **antes** de `setup()`. Por eso el lab solo veía `VALID`.

**Fix:** `firmware/src/ota/OtaArduinoRollbackDefer.cpp` — `verifyRollbackLater()` → `true`.

## Veredicto de laboratorio (pre-defer; reabrir tras upload con defer)

- [ ] `PASS_ROLLBACK` — **no alcanzado**
- [ ] `INCONCLUSIVE_TOOLCHAIN` — **retirado** como conclusión de bootloader; era auto-confirm Arduino
- [ ] `FAIL_ROLLBACK`
- [ ] `ABORT_RECOVERED`

**No instalar imagen B** hasta ver `state=PENDING_VERIFY` en el primer log de app tras `LAB_OTA_CANDIDATE` con el defer flasheado.

### Re-lab (con defer) — write debe ser el bin CON defer

**Fallo 2026-07-19 ~10:13:** `write_ota_partition` → `ModuleNotFoundError: parttool` / `$IDF_PATH` literal. Candidató app1 viejo → `VALID`.

**Éxito calificación A (~10:17):** write-ota via esptool `0x1f0000` + candidate:

| Gate | Evidencia |
|------|-----------|
| `post_set=NEW` | ✅ |
| `verifyRollbackLater=deferred` | ✅ en boot app1 |
| `state=PENDING_VERIFY` | ✅ primer `[OTA] running=app1` |
| Health + confirm | ✅ `Boot local confirmado` → `state=VALID` |

**A calificada.** Siguiente: imagen B (`lab_ota_health_fail`) en slot inactivo → candidate → esperar FAIL + rollback a A. No afirmar `PASS_ROLLBACK` hasta eso.

### Corrida B → rollback (~10:20)

| Paso | Evidencia |
|------|-----------|
| B boot | `ver=0.0.0-lab-b-fail` `app0` `state=PENDING_VERIFY` + `LAB_IMAGE=health_fail` |
| Health FAIL | `health forzado a FAIL` → `invalidando y reiniciando` |
| Rollback a A | `running=app1` `ver=1.0.0` `state=VALID` |

## Veredicto final laboratorio B1c

- [x] `PASS_ROLLBACK` — B en PENDING_VERIFY + health FAIL + vuelta a A VALID (DUT lab, relés sin carga)
- [ ] `INCONCLUSIVE_TOOLCHAIN`
- [ ] `FAIL_ROLLBACK`
- [ ] `ABORT_RECOVERED`

CHK076 (prueba controlada S3 no productivo): **cumplido en banco** con este log. No equivale a “rollback confirmado en campo/planta” sin política de deploy.

