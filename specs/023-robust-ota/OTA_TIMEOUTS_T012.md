# T012 — Timeouts OTA (frescura, confirm remota, TTL descarga / manifest)

**Fecha:** 2026-07-19
**Estado:** **ADOPTADO**
**HEAD de referencia:** post-T061 (`d1cd288`)
**Alcance:** decisión + defaults de config · sin cambiar NO-GO prod/W1+

---

## 1. Tabla congelada

| Parámetro | Valor | Enforce | Notas |
|-----------|-------|---------|--------|
| Frescura elegibilidad (`receivedAt`) | **≤ 90 s** | T014 / gate deploy | Reloj **servidor**; no RTC ESP32 |
| Confirmación remota → `TIMED_OUT` | **15 min** | T025 `OTA_REMOTE_CONFIRM_TIMEOUT_MINUTES` | ≠ rollback garantizado |
| Ventana manifest `expiresAt − issuedAt` | **15 min** | `OTA_MANIFEST_WINDOW_MINUTES` default **15** | Firmada; anti-replay absoluto |
| TTL token descarga | **≤ ventana manifest**; default **15 min** | `OTA_TOKEN_EXPIRY_MINUTES` default **15**; runtime `min(token, window)` | Nunca token > manifest |
| HTTP client | **60 s inactivity** | Firmware `OTA_HTTP_TIMEOUT_MS` | **No** techo total de descarga |

---

## 2. Justificación (red lenta, tamaño, expiry, replay)

### 2.1 Tamaño vs ventana

Artefactos lab actuales ≈ **1.0–1.05 MB**. A 50 kB/s (enlace pobre) ≈ **20–25 s** de transferencia pura; a 100 kB/s ≈ **10 s**.
Margen de **15 min** cubre: cola MQTT, verify de firma, revalidación idle, 1–2 reintentos de GET tras corte, y jitter SNTP — sin alargar la ventana de replay.

Si el artefacto crece (p. ej. >8 MB) o el enlace medido queda &lt;20 kB/s de forma sostenida: **subir juntos** `OTA_MANIFEST_WINDOW_MINUTES` y `OTA_TOKEN_EXPIRY_MINUTES` (mismo valor), documentar en bitácora. **MUST NOT** alargar solo el token por encima del manifest.

### 2.2 Token vs manifest

- El manifest firmado lleva `issuedAt` / `expiresAt` (anti-replay **absoluto**).
- El token de URL es secreto de transporte: TTL **≤** `expiresAt − issuedAt`.
- Publish MQTT tras expiry de manifest → `ManifestExpiredError` / no trigger (ya T052).
- Descarga HTTP: el backend exige `tokenExpiresAt > now` **al abrir** el GET. Un stream ya abierto puede completar tras el instante de expiry (no se corta mid-body). **Reintentos** tras corte requieren token aún válido → otra razón para alinear token=window y no acortar el token solo.

### 2.3 Replay

Defensas normativas (ninguna basta sola):

1. Ventana absoluta firmada `issuedAt ≤ now < expiresAt` en edge (`time_valid`).
2. Binding `deviceId` + `updateId` + `versionInt` / `artifactRef` / `sha256`.
3. Un `updateId` por deployment; terminal → no re-trigger destructivo (redeploy = nuevo `updateId`).
4. Token hasheado en DB; no loguear token en claro.

TTL relativo **no** es la única defensa anti-replay (ADR-B1 §7).

### 2.4 HTTP 60 s

`setTimeout(60000)` = timeout de **conexión / inactividad entre lecturas**, no “la descarga debe acabar en 60 s”. Una transferencia lenta pero con progreso periódico es válida dentro de la ventana de 15 min.

---

## 3. Defaults de entorno (congelados)

```text
OTA_MANIFEST_WINDOW_MINUTES=15
OTA_TOKEN_EXPIRY_MINUTES=15          # MUST be ≤ window; schema default 15
OTA_REMOTE_CONFIRM_TIMEOUT_MINUTES=15
# frescura: constante de política gate (90 s), no env OTA_*
```

Validación runtime (`computeOtaDownloadDeadlines`):

```text
tokenExpiresAt ≤ manifestExpiresAt   # invariante dura (cap + assert)
```

`tokenTtlMs = min(tokenExpiryMinutes, manifestWindowMinutes) * 60_000` y además
`tokenExpiresAtMs = min(issuedAt+tokenTtl, manifestExpiresAt)`.

### Prisma / migraciones

**No se requiere migración Prisma.**
`OtaDeployment.tokenExpiresAt` / `manifestExpiresAt` son `DateTime` **sin** `@default` en schema: el valor lo escribe la app al **crear** el deployment. Cambiar el default de env (`OTA_TOKEN_EXPIRY_MINUTES` 60→15) **solo afecta nuevas inserciones**. Filas existentes **no** se reescriben retroactivamente.

---

## 4. Relación con T061 / NO-GO

Cerrar T012 **no** retira el NO-GO de producción/W1+. Cumple el ítem residual de timeouts en `T061_LIMITS.md` §2 / §4.2.6.

---

## 5. Stop conditions

- Tratar HTTP 60 s como techo total de descarga.
- Token default &gt; ventana manifest sin cap runtime.
- Usar hora ESP32 para frescura backend.
- Interpretar `TIMED_OUT` como rollback garantizado.
- Alargar solo el token “por red lenta” sin alargar el manifest firmado.
