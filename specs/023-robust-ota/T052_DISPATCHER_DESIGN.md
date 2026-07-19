# T052 — Dispatcher canary: precheck / diseño

**Feature:** `023-robust-ota`  
**Task:** T052  
**Estado:** §11 **aprobado** · impl test-first en curso (flag off; MQTT mock)  
**HEAD de referencia:** `3c01a30` (T051 control plane) + slice T052  
**Contratos padre:** T050, T051, T047  

**NO autoriza aún:** canary real / W2 masivo; migrate rollout fuera de lab; 021/026; auto-promote; auto-retry `GATE_SKIPPED`; **activar** `OTA_ROLLOUT_DISPATCH_ENABLED` en flota.

---

## 1. Objetivo

```text
PENDING → CLAIMED (+ deployment) → PUBLISHED (MQTT at-least-once) → status vía T047
```

Componente: `OtaRolloutDispatcher`. Único path que publica triggers desde memberships — solo tras OK §11.

---

## 2. Máquina de membership / outbox (claim durable)

### 2.1 Campo de despacho (extensión schema en impl T052)

Además de `deploymentId` / `triggerPublishedAt` (T051):

| Campo | Tipo | Rol |
|-------|------|-----|
| `dispatchState` | enum `PENDING` \| `CLAIMED` \| `PUBLISHED` \| `SKIPPED` | outbox durable |
| `claimId` | uuid nullable | id del lease de este claim |
| `claimedAt` | timestamptz nullable | inicio lease |
| `claimLeaseUntil` | timestamptz nullable | expiración; worker caído puede re-claim |

Estados:

| `dispatchState` | Significado |
|-----------------|-------------|
| `PENDING` | Elegible para claim (wave actual, `!excluded`) |
| `CLAIMED` | Slot tomado: deployment ligado (o en creación); **cuenta in-flight**; publish puede estar pendiente o en curso |
| `PUBLISHED` | `triggerPublishedAt` set; MQTT ya intentado con éxito de publish API |
| `SKIPPED` | `GATE_SKIPPED` u exclusión; no retry auto |

### 2.2 Semántica **at-least-once** (no exactly-once)

Congelado:

1. Crash **después** de `mqtt.publish` y **antes** de persistir `PUBLISHED` / `triggerPublishedAt` es posible.
2. Retry **MUST**:
   - reutilizar el **mismo** `deploymentId`, `updateId`, token hash y material de manifest firmado;
   - **MUST NOT** crear otro `OtaDeployment` ni rotar token;
   - **MAY** llamar otra vez a `mqtt.publish` con el **mismo** payload canónico.
3. Eso es **at-least-once** hacia el edge, no exactly-once.

**Tolerancia edge (documentar en impl + contrato edge):** el firmware ya rechaza OTA concurrente (`OtaSessionGate` / `ota_in_progress`) y anti-downgrade / same-floor. Un segundo trigger con el **mismo** `updateId` **MUST** ser no-op seguro (ignorar o `skipped`/`ota_in_progress` sin segundo flash). T052 impl añadirá assert/test de contrato en edge o nota normativa cruzada T049 si el no-op por `updateId` aún no es explícito — **MUST** quedar explícito antes de activar publish real.

### 2.3 Algoritmo `dispatchNext` (orden anti-carrera)

**Tx A — claim (antes de contar “hueco” para *otros* y antes de publish):**

1. `SELECT … FROM ota_rollouts WHERE id=$id FOR UPDATE`.
2. Si `status ≠ RUNNING` → abort (no claim).
3. Contar in-flight **DB** (§3). Si `>= maxInFlight` → abort.
4. Candidato: `dispatchState = PENDING`, wave actual, `!excluded`, `ordinal ASC`, `FOR UPDATE SKIP LOCKED` LIMIT 1.
5. Crear o reutilizar deployment (§2.4); link `deploymentId`.
6. Si gate → `SKIPPED`, commit, return (0 MQTT).
7. Si allow → set `dispatchState = CLAIMED`, nuevo `claimId`, `claimedAt`, `claimLeaseUntil = now()+lease`; commit.

**Fuera de tx — publish:**

8. `publishDeployTrigger(deploymentId)` usando token/manifest del deployment existente.

**Tx B — complete:**

9. Si publish API OK → `dispatchState = PUBLISHED`, `triggerPublishedAt = now()`, clear lease.
10. Si publish **falla** → dejar `CLAIMED` (sigue in-flight); retry posterior con mismo deployment; opcional extender lease.
11. Si publish OK pero Tx B no corre (crash) → membership sigue `CLAIMED`; retry: detectar `CLAIMED`+deployment+`triggerPublishedAt` null → **re-publish mismo payload** + Tx B (at-least-once).

**Nunca** invertir el orden: no publicar MQTT sin fila ya `CLAIMED` durable.

### 2.4 Idempotencia de deployment

- Primera claim: `createDeploymentForDevice` → un `updateId`/token.
- Re-claim / retry: `deploymentId` ya set → **prohibido** `INSERT` nuevo; solo re-publish.

Seams `OtaService`: `createDeploymentForDevice` (sin MQTT) + `publishDeployTrigger` (relee deployment; mismo material).

---

## 3. `maxInFlight` desde DB

Cuenta como in-flight (ocupan slot):

```text
membership.dispatchState = CLAIMED
  OR (
    membership ligada a deployment con status ∈
      { PENDING, DOWNLOADING, VERIFYING, APPLYING, PENDING_CONFIRMATION }
  )
```

(Implementación: `COUNT DISTINCT membership` que cumpla lo anterior; evitar doble conteo.)

**No** cuentan: `PENDING` (no claimed), `PUBLISHED` cuyo deployment ya es terminal, `SKIPPED`, `GATE_SKIPPED`/`FAILED`/`ROLLED_BACK`/`TIMED_OUT`/`CONFIRMED`.

`CLAIMED` cuenta **aunque** el proceso muera antes de publish — cierra el hueco de oversubscribe.

Comparar siempre con `ota_rollouts.max_in_flight` persistido.

---

## 4. Pause sin carrera

### 4.1 Regla (congelada)

Pause (y BLOCKED/CANCEL simétrico para *nuevos* envíos) se ejecuta bajo:

```text
BEGIN
  SELECT … FROM ota_rollouts WHERE id=$id FOR UPDATE;  -- serializa vs claim
  status := PAUSED;  -- o ya PAUSED idempotente
COMMIT
```

Efectos:

| Membership al momento del pause | Comportamiento |
|---------------------------------|----------------|
| `PENDING` (no reclamado) | **Cancelado para esta ventana**: no será claimed mientras `PAUSED`. Sigue `PENDING` en DB para **resume** futuro; **MUST NOT** publicarse tras un pause que ya respondió OK |
| `CLAIMED` | Dispatch **iniciado**: **MAY** completar publish + `PUBLISHED` (in-flight permitido T050) |
| `PUBLISHED` / `SKIPPED` | Sin cambio |

**Invariante:** no existe ventana donde `pause` haya committeado `PAUSED` y un claim concurrente aún cree `CLAIMED` **después** — ambos toman el mismo `FOR UPDATE` del rollout: el claim ve `≠ RUNNING` y aborta **antes** de pasar a `CLAIMED`.

Por tanto: si pause respondió OK, ningún membership que siguiera `PENDING` puede publicarse hasta `resume`.

### 4.2 Resume

`PAUSED` → `RUNNING` (tx + FOR UPDATE); dispatcher puede claim otra vez solo `PENDING` de la wave.

---

## 5. Bridge de estados → membership/rollout (sin 2º listener OTA_STATUS)

### 5.1 Prohibición

T052/T053 **MUST NOT** registrar otro `@OnEvent(MQTT_EVENTS.OTA_STATUS)` paralelo al `OtaStatusCoordinator` (T047).

### 5.2 Mecanismo (congelado)

Tras T047 aplicar la transición del deployment **y** device en su tx (+ cola per-device):

1. Coordinator (o método que invoca al final de `processOtaStatus` / watchdog) obtiene `deployResult` + `deployment.rolloutId`.
2. Si `rolloutId` null → fin (deploy unitario).
3. Si set → **llamada coordinada** `OtaRolloutStatusBridge.onDeploymentTerminal({ rolloutId, membershipId?, updateId, status })`  
   - Preferido: **después del commit** de la tx T047 (post-commit hook / `setImmediate` / cola interna), en **tx corta** propia:
     - `ota_rollouts FOR UPDATE`
     - actualizar contabilidad membership si aplica
     - si `FAILED`|`ROLLED_BACK`|`TIMED_OUT` → `BLOCKED` + reason
   - Alternativa aceptable: evento **interno** `ota.deployment.terminal` emitido **solo** desde el coordinator tras commit exitoso — **un** subscriber (`OtaRolloutStatusBridge`), no MQTT.

T053 runbook **consume** la misma bridge; no añade listener MQTT.

### 5.3 Matriz outcome → rollout

| Deployment | Bridge |
|------------|--------|
| `GATE_SKIPPED` | membership `SKIPPED`; no BLOCKED; no auto-retry |
| `CONFIRMED` | éxito; promote **manual** si wave completa |
| `FAILED` / `ROLLED_BACK` / `TIMED_OUT` | rollout `BLOCKED`; stop dispatch |

---

## 6. Locks vs T047 (resumen)

| Path | Locks |
|------|-------|
| Claim/pause/resume | `ota_rollouts FOR UPDATE` primero |
| Claim membership | `SKIP LOCKED` en membership |
| Status edge/watchdog | Solo T047: `PerDeviceAsyncQueue` + `devices FOR UPDATE` |
| Bridge BLOCKED | Post-commit; `ota_rollouts FOR UPDATE`; **nunca** entrelazar device lock en orden inverso |

---

## 7. Auditoría

Igual T051 + dispatch:

- `ota.rollout.dispatch` — `rolloutId`, `tenantId`, `deviceId`, `updateId`, `deploymentId`, `wave`, `claimId`
- `ota.rollout.dispatch.gate_skipped` — + `detail`
- **MUST NOT** tokens/secretos
- Replay at-least-once: audit opcional `ota.rollout.dispatch.replay` con mismo `updateId`

---

## 8. Plan de pruebas (incl. límites de crash)

| # | Escenario | Expectativa |
|---|-----------|-------------|
| 1 | Claim idempotente | 2× dispatch → 1 deployment / 1 updateId |
| 2 | **Publish OK + crash antes de PUBLISHED** | Retry re-publish mismo updateId/token; 0 nuevo deployment; edge tolerante |
| 3 | **Publish fallido** | Queda CLAIMED; in-flight; retry mismo deployment; 0 INSERT |
| 4 | **Dos dispatchers concurrentes** | SKIP LOCKED / unique → ≤ maxInFlight CLAIMED+in-flight; 0 doble deployment mismo device |
| 5 | **Pause vs claim** | Tras pause OK: 0 publish de memberships que estaban PENDING; CLAIMED puede completar |
| 6 | maxInFlight desde DB | CLAIMED cuenta aunque sin PUBLISHED |
| 7 | PAUSED/BLOCKED | 0 nuevos CLAIMED |
| 8 | GATE_SKIPPED | SKIPPED, 0 MQTT, no retry |
| 9 | Bridge FAILED/… | BLOCKED; **0** segundo listener OTA_STATUS |
| 10 | MQTT mock | conteo publish; cero broker real |
| 11 | Flag dispatch off | default; sin fan-out masivo |

---

## 9. Activación

| Modo | |
|------|--|
| Default | `OTA_ROLLOUT_DISPATCH_ENABLED` unset/false |
| Lab | flag + invoke explícito / endpoint SUPERADMIN |
| Prod flota | solo post OK §11 + orden humana; migrate rollout solo lab hasta orden |

---

## 10. Relación tasks

```text
T051 [x]
  → T052 diseño + fixes carrera (este doc)
       → OK §11 → impl test-first
       → revisión activación publish
  → T053 bridge/runbook (sin 2º listener MQTT)
  → T054 regresión 021
```

---

## 11. Checklist OK humano → autorizar impl test-first

- [x] Outbox **at-least-once**: mismo deployment/updateId/token; replay MQTT permitido; edge tolera (§2.2)
- [x] Claim durable `PENDING→CLAIMED→PUBLISHED`; CLAIMED cuenta in-flight (§2.1–2.3, §3)
- [x] Pause serializado: PENDING no se publica tras pause OK; CLAIMED puede completar (§4)
- [x] Bridge post-T047 coordinada; **sin** 2º `@OnEvent(OTA_STATUS)` (§5)
- [x] Suite crash/concurrencia/pause §8 aceptada
- [x] Sin canary real / migrate prod en este paso

**Tras marcar estos ítems:** aprobar T052 para implementación test-first (MQTT mock, flag off).

### Activación publish real (siguiente gate)

Pendiente revisión humana tras evidencia lab de crash / concurrencia / pause / bridge. Hasta entonces `OTA_ROLLOUT_DISPATCH_ENABLED=false`.

---

## 12. Review riesgos (pre-activación lab) — 2026-07-19

### 12.1 Contenido exacto de `triggerPayload` (plaintext en memoria/MQTT)

```json
{
  "schemaVersion", "keyId", "target", "channel",
  "version", "versionInt", "updateId", "deviceId",
  "artifactRef", "sizeBytes", "sha256",
  "issuedAt", "expiresAt", "signature",
  "url"   // ← incluye /ota/download/{plainToken}  ※ SECRETO
}
```

El manifest firmado **no** incluye `url`/token; el envelope MQTT sí. Por tanto **MUST NOT** persistir JSON legible.

**Persistencia:** columna `trigger_payload_sealed` =
`v1:gcm:` + base64url(**nonce[12] aleatorio único** ‖ **tag[16]** ‖ ciphertext) AES-256-GCM.
AAD=`deploymentId`. Tag/AAD inválido ⇒ fail-closed (`SealedSecretError` / HTTP `trigger_unavailable`).
**MUST NOT** exponer sealed, plaintext ni errores de unseal en HTTP, audit o logs.

**Clave:**
- `SECRETS_AT_REST_KEY` **obligatoria** en `NODE_ENV=production` (independiente de JWT).
- HKDF(`JWT_SECRET`, purpose `hidrolisis/ota-trigger-payload/v1`) **solo** fallback `development`/`test`.
- Rotar JWT en prod **no** debe invalidar triggers pendientes sellados con clave dedicada.

Replay: unseal del mismo blob; nunca re-firmar ni rotar token.
`manifest_expires_at` (no secreto) permite gate de expiración sin unseal.

### 12.2 Create + enlace atómico

`OtaService.claimNextMembershipAtomic(rolloutId)` en **una** tx:
`FOR UPDATE` rollout → `SKIP LOCKED` PENDING → create deployment(+sealed) → membership `CLAIMED`/`SKIPPED` + `deploymentId`.
Crash pre-commit → 0 huérfanos. Idempotencia: `membership.deploymentId` `@unique`; re-entry reutiliza el mismo deployment.

### 12.3 Replay tras `expiresAt`

No publicar. Marcar deployment `FAILED`/`manifest_expired` → bridge `BLOCKED` (matriz T050 §4.2 FAILED).

### 12.4 `maxInFlight`

`CLAIMED` siempre; `PUBLISHED` mientras deploy no-terminal; cualquier deploy in-flight ligado.

### 12.6 Harden cifrado (pre-W0 lab)

- Nonce GCM 96-bit aleatorio **único por seal**; empaquetado con tag 128-bit y versión `v1:gcm:`.
- Fallo de tag/AAD/formato ⇒ `SealedSecretError` / HTTP `503 trigger_unavailable` (sin sealed ni detalle crypto).
- `SECRETS_AT_REST_KEY` required en production (Joi + resolve); JWT HKDF solo development/test.
- `sanitizeForLog` redacta `triggerPayloadSealed` / sealed / plaintext.

### 12.7 Gate W0 laboratorio (humano)

Tras OK commit local T052: **un** W0 con flag temporalmente activo, 1 membership, `maxInFlight=1`, potencia aislada, monitoreo MQTT/serial. **Prohibido W1/W2.**
