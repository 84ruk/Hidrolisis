# Protocolo de laboratorio 023‑B1c — rollback OTA en ESP32‑S3

**Estado:** candidatura in-device (`LAB_OTA_CANDIDATE`) + `verifyRollbackLater()` diferido (Arduino).
**No** declara rollback habilitado en campo hasta `PASS_ROLLBACK` con evidencias.
**Prohibido:** MQTT, ruta `Update.*`, Waveshare con cargas en relés (terminales desconectadas OK).

Referencia Espressif: [App rollback](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-reference/system/ota.html#app-rollback).

---

## Arduino: diferir auto-confirm (`verifyRollbackLater`)

El core Arduino (`initArduino`) confirma `PENDING_VERIFY` **antes** de `setup()` si `verifyRollbackLater()` es `false` (default). Eso hacía ver `post_set=NEW` y luego boot `VALID` sin health B1b — **falso** `INCONCLUSIVE` de bootloader.

Este firmware overridea `verifyRollbackLater()` → `true` en `firmware/src/ota/OtaArduinoRollbackDefer.cpp`. Gate de lab: el **primer** `[OTA] running=…` en `setup` debe mostrar `PENDING_VERIFY`.

---

## Clasificación de resultado

| Resultado | Interpretación |
|-----------|----------------|
| `PASS_ROLLBACK` | B llega a `PENDING_VERIFY`, falla health, A vuelve como `VALID` |
| `INCONCLUSIVE_TOOLCHAIN` | B no llega a `PENDING_VERIFY`; **no** concluir que rollback esté roto |
| `FAIL_ROLLBACK` | B llega a `PENDING_VERIFY` pero no regresa a A |
| `ABORT_RECOVERED` | Se restauró backup; **no** cuenta como PASS |

---

## Imágenes

| ID | Env | Identidad serial | Health |
|----|-----|------------------|--------|
| **A** | `dev` (baseline) | `FIRMWARE_VERSION` normal + `state=VALID` tras calificación | OK |
| **B** | `lab_ota_health_fail` | `0.0.0-lab-b-fail` / `verInt=90001` + `LAB_IMAGE=health_fail` | Forzado FAIL |

Guard: `OTA_LAB_FORCE_HEALTH_FAIL` + `BUILD_ENV_DEV`/`PROD` → `#error`.

Comandos serial (builds **no** `prod`):

| Cmd | Efecto |
|-----|--------|
| `LAB_OTA_STATUS` | Imprime `[OTA] running=… state=…` |
| `LAB_OTA_SLOTS` | Estado de `running` + `next_update` + flag rollback del app-build |
| `LAB_OTA_CANDIDATE` | `esp_ota_set_boot_partition` + log `post_set` + reboot |
| `LAB_OTA_HELP` | Ayuda breve |

---

## Capacidad de flash (obligatorio primero)

1. Con confirmación humana del puerto:

```bash
./firmware/scripts/lab-ota-rollback.sh flash-id --port <PORT>
```

2. Anotar tamaño real (`Detected flash size: NMB`).
3. Backup = exactamente `N * 1024 * 1024` bytes desde offset `0x0`.
4. **`0x400000` solo si el DUT confirma 4 MB.** No asumir.

---

## Por qué no `otatool switch`

`otatool.py switch_ota_partition` solo reescribe `ota_seq` (+ CRC). **No** llama a `esp_ota_set_boot_partition`, por lo que **no** escribe `ESP_OTA_IMG_NEW`.

Resultado observado en banco: cambia `app0`↔`app1` pero `state=UNDEFINED` → **no** sirve para calificar rollback.

Usar `otatool` solo para **escribir** el `.bin` en el slot inactivo (`write_ota_partition`).

---

## Calificación explícita de A (antes de instalar B)

Un `pio upload` USB **no** implica `VALID` ni `PENDING_VERIFY`.

```text
1. (Recomendado) erase-otadata — limpia otadata sucio por switches previos
2. Flash A (dev) con OtaArduinoRollbackDefer (verifyRollbackLater=true)
3. Escribir el mismo A.bin en el slot inactivo (otatool write_ota_partition)
4. Serial: LAB_OTA_CANDIDATE
   → mirar post_set target=… state=NEW   ← si no es NEW, abortar diagnóstico
5. Boot A: primer [OTA] running=… state=PENDING_VERIFY  ← sin defer Arduino se veía VALID
6. Health OK → confirm local (“Boot local confirmado”)
7. LAB_OTA_STATUS / LAB_OTA_SLOTS        ← state=VALID
```

Gate: si `post_set` ≠ `NEW` o tras boot ≠ `PENDING_VERIFY` (con defer flasheado) → `INCONCLUSIVE_TOOLCHAIN`; **no** instalar B.

---

## Procedimiento resumido

Script: `firmware/scripts/lab-ota-rollback.sh` (pide `yes` antes de puerto/escritura).

1. `flash-id` → tamaño real.
2. `backup` del tamaño exacto + SHA-256.
3. Construir A: `pio run -e dev` (+ upload).
4. `erase-otadata` (recomendado tras switches previos).
5. Re-upload A si el boot quedó ambiguo; escribir A.bin en slot inactivo.
6. `candidate-serial` — capturar `post_set target=NEW`.
7. Verificar boot `PENDING_VERIFY` → confirm → `VALID`.
8. Construir B: `pio run -e lab_ota_health_fail`.
9. Escribir B en slot inactivo; `LAB_OTA_CANDIDATE` desde A.
10. Serial: B `PENDING_VERIFY` + health FAIL + rollback a A `VALID`.
11. Clasificar; archivar logs. Restore backup si abort.

---

## Evidencias

- Log serial calificación A (`PENDING_VERIFY` → confirm → `VALID`)
- Log serial B (`PENDING_VERIFY` → fail → A `VALID`)
- SHA backup; no afirmar campo sin `PASS_ROLLBACK`
