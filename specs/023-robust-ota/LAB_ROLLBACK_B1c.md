# Protocolo de laboratorio 023‑B1c — rollback OTA en ESP32‑S3

**Estado:** fixture de laboratorio listo para corrida humana.
**No** declara rollback habilitado en campo hasta `PASS_ROLLBACK` con evidencias.
**Prohibido:** MQTT, ruta `Update.*`, Waveshare con cargas en relés (terminales desconectadas OK).

Referencia Espressif: [App rollback](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-reference/system/ota.html#app-rollback).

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

---

## Capacidad de flash (obligatorio primero)

1. Con confirmación humana del puerto:

```bash
./firmware/scripts/lab-ota-rollback.sh flash-id --port <PORT>
# o: esptool.py --chip esp32s3 --port <PORT> flash_id
```

2. Anotar tamaño real (`Detected flash size: NMB`).
3. Backup = exactamente `N * 1024 * 1024` bytes desde offset `0x0`.
4. **`0x400000` solo si el DUT confirma 4 MB.** No asumir.

---

## Calificación explícita de A (antes de instalar B)

Un `pio upload` USB **no** implica `VALID`. Bitácora mínima:

```text
A escrita en ota_0
→ A seleccionada como candidata (p. ej. hipótesis otatool switch → NEW)
→ boot A en PENDING_VERIFY   ← verificar por serial: state=PENDING_VERIFY
→ health OK
→ A confirma localmente      ← "Boot local confirmado"
→ verificar A = VALID        ← logRunningImageIdentity: state=VALID
```

Solo entonces está permitido instalar B.

Si tras el switch A **no** aparece `PENDING_VERIFY` → registrar `INCONCLUSIVE_TOOLCHAIN` (o abortar calificación); **no** instalar B asumiendo rollback.

---

## Hipótesis `otatool switch_ota_partition`

La documentación IDF indica que `esp_ota_set_boot_partition()` deja la app en `NEW` (con rollback habilitado) y el bootloader la pasa a `PENDING_VERIFY` en el primer boot.

En este repo, `otatool.py` **no** viene empaquetado en Arduino-ESP32 PlatformIO; puede requerir checkout ESP-IDF (`$IDF_PATH/components/app_update/otatool.py`).

**Tratar `switch_ota_partition` como hipótesis de laboratorio**, no como garantía de `NEW`.
Antes de concluir cualquier resultado: verificar estado real por:

- Serial: `[OTA] running=… state=…`
- y/o lectura de `otadata` con la herramienta del toolchain disponible ese día

---

## Procedimiento resumido

Script: `firmware/scripts/lab-ota-rollback.sh` (pide `yes` antes de puerto/escritura).

1. DUT S3 lab, relés **sin carga** / terminales desconectadas.
2. `flash-id` → tamaño real.
3. `backup` del tamaño exacto + SHA-256.
4. Construir A: `pio run -e dev`.
5. Escribir A en `ota_0` (upload o write_flash) — confirmación humana.
6. Ciclo de calificación A → `VALID` (arriba).
7. Construir B: `pio run -e lab_ota_health_fail` (verificar que `dev`/`prod` con el flag fallan de compilar).
8. Escribir B en slot **inactivo**; candidatar boot (hipótesis otatool) — confirmación humana.
9. Verificar serial: B `PENDING_VERIFY` + `LAB_IMAGE=health_fail` + `Health FAIL` + invalid+reboot.
10. Verificar A `VALID` de nuevo.
11. Clasificar resultado; archivar logs. Restaurar backup si abort.

---

## Evidencias

- `flash_id` (tamaño), SHA backup, SHA A.bin / B.bin, commit SHA
- Log serial calificación A (`PENDING_VERIFY` → confirm → `VALID`)
- Log ciclo B → A
- Resultado de la tabla (`PASS_ROLLBACK` / …)

CHK076 del checklist solo tras `PASS_ROLLBACK` revisado por humano.
