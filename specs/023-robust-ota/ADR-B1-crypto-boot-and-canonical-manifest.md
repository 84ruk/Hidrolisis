# ADR-B1 — Crypto, boot confirmation y manifest canónico (023 OTA robusta)

**Status:** Accepted (dirección técnica; **no** autoriza implementación de código OTA ni claves de producción)
**Date:** 2026-07-18
**Branch:** `023-robust-ota`
**Spec:** [spec.md](./spec.md)
**Precheck:** 023-B0 (lectura) + precisiones humanas 2026-07-18

**References:**
- [ESP-IDF OTA / app rollback](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-reference/system/ota.html)
- Spec 023-A (T003): raíz, campos firmados, no recovery-downgrade, frescura `receivedAt`, healthcheck ≠ red

---

## Context

F6-A descarga por URL+SHA-256 sin manifest firmado; `markBootValid()` corre demasiado pronto; no hay `time_valid` ni estado confirmado persistido. 023-B0 confirmó particiones duales y `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE` en el **SDK Arduino esp32s3 actualmente usado**, más mbedtls ECDSA P-256 y `node:crypto` sin deps nuevas.

Este ADR congela decisiones de **023-B1 documental** (crypto + canónico + boot + gates de tiempo). La implementación de firmware/backend queda para un slice posterior con OK humano explícito.

---

## Decision 1 — Firma y verificación

| Ítem | Decisión |
|------|----------|
| Algoritmo | **ECDSA P-256 (secp256r1) + SHA-256** sobre el material canónico |
| Backend | `node:crypto` (`generateKeyPairSync('ec',{namedCurve:'P-256'})`, `sign('sha256', …)`, `verify`) |
| Firmware | mbedTLS ya presente en el framework (`MBEDTLS_ECDSA_C`, `SECP256R1`) |
| Encoding de firma | **DER ASN.1**, serializado como **hexadecimal minúscula** (sin `0x`, sin espacios) |
| Encoding de pubkey raíz (transporte/docs) | SPKI PEM o raw uncompressed documentado en el vector; verify en device vía parse mbedtls compatible |
| No elegido | Ed25519 (no habilitado en mbedtls S3 del package actual), HMAC simétrico, RSA Secure Boot key para manifests |

**Consecuencia:** no añadir `lib_deps` de crypto en PlatformIO para B1.

---

## Decision 2 — Rollback: evidencia vs prueba de banco

**Redacción normativa:**

> El rollback OTA dual está **habilitado en el SDK Arduino ESP32-S3 actualmente usado** por este repo (`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y` / `CONFIG_APP_ROLLBACK_ENABLE` en el package PlatformIO inspeccionado). Las particiones `min_spiffs` (`ota_0`/`ota_1`/`otadata`) permiten actualización en el slot inactivo.
> Esto es **evidencia fuerte de configuración del toolchain**, **no** prueba de banco.
> **Pendiente:** prueba controlada en un **ESP32-S3 no productivo** (nuevo firmware en `PENDING_VERIFY` → omitir `markBootValid` → reboot → observar rollback al slot previo).
> **No** afirmar “rollback confirmado en campo/planta”.

El `-DBOOTLOADER_APP_ROLLBACK_ENABLE=1` de `platformio.ini` **no** es la fuente de verdad; no debe usarse como prueba.

**Arduino-ESP32 (obligatorio en este stack):** el core llama `esp_ota_mark_app_valid_cancel_rollback()` en `initArduino()` si la imagen está en `PENDING_VERIFY` y `verifyRollbackLater()` es `false` (default), vía `verifyOta()` débil que retorna `true`. Eso confirma **antes** de `setup()` y oculta `PENDING_VERIFY` al healthcheck de app. La impl **MUST** override `verifyRollbackLater()` → `true` (ver `firmware/src/ota/OtaArduinoRollbackDefer.cpp`) para diferir la confirmación al path local (health → `markBootValid` / invalid).

**Obligatorio:** `markBootValid()` solo tras healthcheck local (§5), no en arranque temprano del core. Con rollback ON, si la app no confirma, el siguiente reinicio provoca rollback (modelo oficial `ESP_OTA_IMG_PENDING_VERIFY`).

---

## Decision 3 — Material canónico y `artifactRef`

### 3.1 Campos firmados (obligatorios; orden fijo)

```text
schemaVersion
keyId
target
channel
version
versionInt
updateId
deviceId
artifactRef
sizeBytes
sha256
issuedAt
expiresAt
```

`signature` **no** forma parte del material firmado.

### 3.2 Serialización canónica (líneas)

1. Una línea por campo: `name=value\n` (UTF-8).
2. Orden **exactamente** el de §3.1.
3. Enteros en decimal sin ceros a la izquierda (`versionInt`, `sizeBytes`, `schemaVersion`).
4. Timestamps ISO-8601 UTC con milisegundos y sufijo `Z` (ej. `2026-07-18T18:00:00.000Z`).
5. Hex de `sha256` en **minúsculas**.
6. Terminador: newline final tras el último campo.

### 3.3 `artifactRef` (firmado, no secreto)

- Identificador opaco o estable del artefacto (ej. `fw:sha256:<hex>` o id de release interno).
- **MUST** ir firmado.
- **MUST NOT** contener URL ni token de descarga.
- La URL/token MAY cambiar sin invalidar la firma **solo si** el binario descargado sigue coincidiendo con `sha256`/`sizeBytes`/`artifactRef`.
- Cambiar imagen, `target`, `deviceId`, `updateId`, `artifactRef` o hash **MUST** invalidar firma.

### 3.4 Descarga

- Edge solo acepta **HTTPS** hacia un **host permitido/configurado** (allowlist; detalle de configuración = impl).
- **MUST NOT** registrar el token en logs, NVS de depuración ni audit de device.
- Backend audit MUST NOT persistir token en claro.

### 3.5 Vector golden

Ver [vectors/GOLDEN_ECDSA_P256_V1.md](./vectors/GOLDEN_ECDSA_P256_V1.md): material canónico + **clave pública** TEST-ONLY + firma DER hex + casos de rechazo.
**Sin clave privada en Git.** Firmar en tests solo con fixture local/efímero gitignored.
El golden valida **`verify`**, no igualdad byte-a-byte de firmas re-generadas (ECDSA no determinista).

---

## Decision 4 — Gate `time_valid`

El ESP32 **no** tiene reloj absoluto garantizado tras boot.

| Condición | Comportamiento edge |
|-----------|---------------------|
| Sin hora válida (`time_valid == false`) | **Rechazar OTA antes de flash** (`GATE_SKIPPED` / failed de política; sin escritura) |
| Con hora válida | Exigir `issuedAt ≤ now < expiresAt` (clock usado = el que define `time_valid`, p. ej. SNTP ya sincronizado — mecanismo exacto TBD en impl, pero el gate es obligatorio) |
| Defensa anti-replay | **MUST NOT** usar solo TTL relativo del token/manifest como única defensa; la ventana absoluta firmada (`issuedAt`/`expiresAt`) es normativa |

Backend sigue calculando frescura de **idle** con `receivedAt` server-side (023-A); eso es ortogonal a `time_valid` del edge.

---

## Decision 5 — Healthcheck local y confirmación remota

### 5.1 Healthcheck local (mínimo)

Antes de `esp_ota_mark_app_valid_cancel_rollback()`:

1. Salidas/control en **estado seguro** (sin energizar actuadores de proceso; sin “intent resume”).
2. NVS/config **legible** (load sin corrupción/panic).
3. Varios ciclos estables de runtime / alimentación de watchdog.

**MUST NOT** depender de: Wi‑Fi, MQTT, ni confirmación remota del backend.

Tras pasar → **confirmación local** (`markBootValid`).
Después → **intentar** publicar resultado al backend (separado).

### 5.2 Backend `timed_out`

Significa **“sin confirmación remota recibida”**, **no** “rollback confirmado”.
Rollback solo se afirma con evidencia local/reportada (`rolled_back`) o prueba de banco.

Alineado al modelo IDF: app en `PENDING_VERIFY` hasta diagnóstico + confirmación explícita.

---

## Decision 6 — `ConfirmedOtaState` persistido

Tras confirmación local exitosa, persistir al menos:

| Campo | Nota |
|-------|------|
| `versionInt` | MUST corresponder a **información compilada de la imagen** (p. ej. embebida en el binario / `esp_app_desc_t` / constante de build de **esa** imagen), **no** solo a un valor editable en NVS de config operativa |
| `updateId` | Del manifest aplicado |
| `imageSha256` | SHA-256 de la imagen confirmada (el del manifest verificado) |

**Corte de energía** entre `markBootValid` y persistir `ConfirmedOtaState`:

- Documentar orden preferido: (1) healthcheck OK → (2) escribir estado “pending_persist”/registro durable → (3) `markBootValid` → (4) marcar estado `confirmed` durable, **o** diseño equivalente con recuperación en el próximo boot: si partición activa ya no está `PENDING_VERIFY` pero falta registro, **reconstruir** desde `esp_app_desc` + hash conocido / re-leer metadatos y completar persistencia (fail-closed si inconsistente).
- Detalle atómico exacto = tarea de impl; este ADR exige que el diseño **no** pierda anti-rollback lógico (versionInt confirmado) por un brownout a mitad de camino.

Anti-rollback de políticas: rechazar `versionInt` no **estrictamente superior** al `ConfirmedOtaState.versionInt` (recovery downgrade sigue **prohibido** hasta T015/023-B policy).

---

## Decision 7 — Tiempos (propuestas; no congelar frescura aún)

| Parámetro | Propuesta | Estado |
|-----------|-----------|--------|
| Manifest window (`expiresAt − issuedAt`) | **15 min**, sujeto a `time_valid` | Propuesta — OK humano para hardcode |
| Token download TTL | **15 min** (≤ window manifest), sujeto a `time_valid` | Propuesta (hoy env default 60) |
| Frescura idle backend | **No fijar 120 s** hasta registrar cadencia real | Heartbeat firmware actual: `HEARTBEAT_INTERVAL_MS = 30000` en `main.cpp`; rate-limit broker path 5 s; debounce WS 60 s. Multiplicador de frescura = **decisión humana** tras medir `receivedAt` en ops |
| Confirmación remota → `timed_out` | **15 min** | **Adoptado T025** (`OTA_REMOTE_CONFIRM_TIMEOUT_MINUTES`; ≠ rollback) |
| HTTP client | **60 s = timeout de conexión/inactividad**, **no** techo total de descarga | Corrección normativa vs F6-A (`setTimeout(60000)` hoy — reinterpretar/ajustar en impl) |

---

## Decision 8 — Raíz y Secure Boot (fase intermedia)

| Fase | Postura |
|------|---------|
| **023-B1 (intermedia)** | Raíz pública ECDSA **embebida en la imagen de app**. Protege autenticidad OTA ante red/backend/manipulación de manifest. **No** se etiqueta como raíz inmutable fuerte ante adversario con acceso físico a flash. |
| **Industrial + adversario físico** | Secure Boot v2 + Flash Encryption siguen siendo **requisito separado** (feature/factory; `SECURITY_HARDWARE_PLAN.md`). Espressif: Secure Boot protege la carga de imágenes verificadas. |

NVS: solo keyset **secundario** firmado por la raíz (023-A).

---

## Consequences

### Positive
- Crypto viable sin deps nuevas.
- Binding device/artefacto/`artifactRef` sin secretos en el manifest.
- Boot confirmation alineada a IDF y a 023-A (`timed_out` ≠ rollback).
- `time_valid` cierra el hueco de reloj del ESP32.

### Negative / risks
- Sin Secure Boot, sustitución física de la imagen puede reemplazar la raíz embebida.
- `time_valid` exige definir fuente de tiempo (SNTP/etc.) en impl — bloqueante para OTA si no hay hora.
- HTTP inactivity vs download total debe revalidarse en redes lentas.
- Prueba de banco rollback: **PASS_ROLLBACK** en DUT lab 2026-07-19 (`specs/023-robust-ota/lab-runs/2026-07-19-b1c-bitacora.md`). Requiere `verifyRollbackLater()` en Arduino.
### Out of scope (este ADR)
- Código OTA, migraciones Prisma, topics nuevos, claves de producción.
- 021, 026/Modbus/B-06.
- Recovery downgrade (sigue TBD / T015).

---

## Implementation gate (antes de escribir código OTA)

1. Revisión humana de este ADR.
2. Verify cruzado del vector golden Node ↔ mbedTLS (lab).
3. Prueba controlada rollback en S3 no productivo: **cumplida en banco** (2026-07-19 PASS_ROLLBACK); campo/planta aparte.
4. Decisión humana de multiplicador de frescura tras cadencia medida.
5. Slice de código autorizado (paths en B0 §8) — commit separado.

---

## Record of approval (crypto)

Aprobado explícitamente: ECDSA P-256 + SHA-256, `node:crypto`, mbedTLS existente, material canónico de líneas, firma DER ASN.1 hex minúscula, `artifactRef`, `time_valid`, healthcheck local, `ConfirmedOtaState`, tiempos corregidos, Secure Boot como fase posterior / requisito industrial.
