# T050 — Phase 5: decisión de rollout / recovery (precheck)

**Feature:** `023-robust-ota`  
**Task:** T050  
**Estado:** **aprobado** (OK humano 2026-07-19) · T051 autorizado  
**HEAD de referencia:** `68b8e1d` (Phase 4/4b cerrada)  
**Alcance de este documento:** diseño y criterios congelados. **No** autoriza:

- despliegue masivo a flota,
- Secure Boot / factory flash (solo referencia),
- cambios a **021** / **026** / Modbus / B-06,
- UI cosméticas.

Phase 5 abierta a implementación acotada **T051→T054** bajo este contrato. W2 / flota completa exige promote explícito post-T052/T053.

---

## 1. Objetivo de Phase 5

| Capacidad | Tasks |
|-----------|--------|
| ACL MQTT + idempotencia `updateId` + exclusión mutua DB | T051 |
| Canary / cohortes + pause/resume + audit | T052 |
| Runbook recovery (estados + evidencia de desbloqueo) | T053 |
| Regresión 021 (sin modificar 021/026) | T054 |

Dependencias ya cerradas que Phase 5 **consume** (no reabre): firma/T015, gates T040–T049, confirm/watchdog/T047.

---

## 2. Cohortes / canary — lista congelada y determinista

### 2.1 Snapshot al crear el rollout (invariante)

Al **crear** un rollout se congela de forma inmutable:

```text
tenantId + firmwareId (version/versionInt) + targetDeviceIds[]  (lista objetivo ordenada)
```

- W0 (lab/DUT), si aplica, es un **subconjunto declarado** de `targetDeviceIds` (allowlist), no devices fuera de la lista.
- **Cada `deviceId` participa una sola vez** en el rollout (una membership; un outcome contable).
- No se recalcula la flota tenant en caliente para “añadir” devices a mitad de rollout.

### 2.2 Waves

| Wave | Quién | Tamaño |
|------|-------|--------|
| **W0** | Subconjunto lab explícito ⊆ target | 1 (recomendado) … 2 |
| **W1** | Calculado **una vez** sobre elegibles = `targetDeviceIds \ W0` | ver fórmula |
| **W2** | Resto de `targetDeviceIds` aún no asignados a W0/W1 | resto |

**Fórmula W1 (congelada):**

```text
elegibles = |targetDeviceIds \ W0|
W1_size   = min(3, max(1, ceil(0.05 * elegibles)))   // si elegibles ≥ 1
W1_size   = 0                                         // si elegibles = 0
```

Selección W1: primeros `W1_size` de elegibles según el **orden fijo** de `targetDeviceIds` (determinista; sin random).

**Despliegue masivo** = promover W2 sin pause y sin límites §3. **No autorizado** hasta T052+T053 `[x]` + OK humano de promote.

### 2.3 Contabilidad de outcomes (por device, una vez)

| Clasificación | Estados / nota |
|---------------|----------------|
| **Éxito** | `CONFIRMED` |
| **In-flight** | `PENDING` (trigger ya publicado o slot tomado para envío) \| `DOWNLOADING` \| `VERIFYING` \| `APPLYING` \| `PENDING_CONFIRMATION` |
| **Skip no éxito** | `GATE_SKIPPED` — **no** es éxito; **no** es in-flight; **no** se reintenta automáticamente |
| **Bloqueantes de wave/rollout** | `FAILED` \| `ROLLED_BACK` → rollout pasa a control **`BLOCKED`** |
| **Revisión explícita** | `TIMED_OUT` → rollout pasa a control **`BLOCKED`** (sub-razón timeout); no promote hasta desbloqueo humano |

`GATE_SKIPPED`: el device queda con outcome skip; para incluirlo de nuevo hace falta **acción humana** (nuevo rollout o exclusión auditada del target — no auto-retry en el mismo rollout).

### 2.4 Estado de control del rollout

```text
RUNNING | PAUSED | BLOCKED | COMPLETED | CANCELLED
```

| Estado | Significado |
|--------|-------------|
| `RUNNING` | Puede publicar triggers según wave + concurrencia |
| `PAUSED` | No nuevos triggers; in-flight terminan (§3) |
| `BLOCKED` | Tras `FAILED` / `ROLLED_BACK` / `TIMED_OUT` (u operador); **no** promote ni nuevos triggers hasta desbloqueo con evidencia (§4.2) |
| `COMPLETED` | Todos los memberships en éxito o skip/exclusión auditada aceptada; sin bloqueantes abiertos |
| `CANCELLED` | Cancelado; no nuevos triggers |

Avance W0→W1→W2: **manual** (promote); requiere rollout `RUNNING` (no `BLOCKED`/`PAUSED`) y criterios de wave en §2.5.

### 2.5 Criterios de avance de wave

| Criterio | Regla |
|----------|--------|
| Éxito de wave | Todo device de la wave en `CONFIRMED` |
| `FAILED` / `ROLLED_BACK` | → `BLOCKED`; **no** promote |
| `TIMED_OUT` | → `BLOCKED` (revisión); **no** promote hasta desbloqueo |
| `GATE_SKIPPED` | No cuenta como éxito; no auto-retry; promote de wave solo si ese device fue **excluido** con audit o la wave se redefine en **nuevo** rollout |
| Gates idle/fresco | Siguen T042/T044 en cada trigger |

---

## 3. Pause / resume / cancel y concurrencia

### 3.1 Semántica de pause (explícita)

Al `PAUSED`:

1. **MUST NOT** publicar **nuevos** triggers MQTT.
2. **MUST NOT** iniciar envío de memberships aún en cola cuya fila `OtaDeployment` esté `PENDING` **sin** trigger publicado (o equivalente “queued-not-sent”) — permanecen no enviados hasta resume.
3. **MUST** dejar que memberships **in-flight** (§2.3) **terminen** solos hasta estado terminal.
4. **MUST NOT** cancelar ni reiniciar in-flight; **MUST NOT** enviar comandos de proceso ni abort remoto de flash.

Audit: `ota.rollout.pause`.

### 3.2 Resume

- Solo desde `PAUSED` → `RUNNING` (idempotente si ya `RUNNING`).
- Reanuda cola no enviada; re-evalúa idle/fresco **en el momento** del trigger.
- **MUST NOT** resume desde `BLOCKED` sin pasar por desbloqueo §4.2.
- Audit: `ota.rollout.resume`.

### 3.3 Cancel

- → `CANCELLED`; no nuevos triggers; queued-not-sent no se envían.
- In-flight: misma regla que pause (terminan solos).
- **MUST NOT** borrar `ConfirmedOtaState` ni downgrade remoto.

### 3.4 Concurrencia

| Ámbito | Límite v1 |
|--------|-----------|
| Por rollout | `maxInFlight = 1` (W0/W1); `≤ 3` (W2) |
| Por device | ≤ 1 OTA no-terminal |
| Por tenant | **Exactamente un** rollout en `RUNNING` (ver §6) |

In-flight = conjunto §2.3 (incluye `PENDING` ya tomado para envío). `GATE_SKIPPED` **no** ocupa in-flight.

---

## 4. Recovery

### 4.1 Imagen de recuperación (T015)

Toda imagen usada para recovery ops / redeploy / “arreglar” canary:

```text
versionInt_candidato > ConfirmedOtaState.versionInt (floor del device)
```

**MUST NOT** downgrade remoto ni borrar floor por API/MQTT. Factory USB/UART solo según T015 (referenciado en T053, no implementado aquí).

### 4.2 Matriz + evidencia humana para desbloquear `BLOCKED`

| Estado device / causa | Significado | Evidencia humana mínima para desbloquear rollout | Acción típica post-desbloqueo |
|----------------------|-------------|------------------------------------------------|-------------------------------|
| **FAILED** | Fallo terminal pre/post flash | Causa identificada (log/`detail`); artefacto o procedimiento corregido | Nuevo `updateId` + imagen `versionInt` estrictamente mayor si el floor avanzó o para sustituir release malo |
| **ROLLED_BACK** | Evidencia de revert edge | Bitácora de rollback + root cause aceptada | Imagen **superior** firmada; nuevo deploy bajo gates |
| **TIMED_OUT** | Confirmación remota ausente ≠ rollback | Lectura FW actual + HB + (si aplica) slot/health; operador registra si device está en candidata sana o en previa | Si sano en candidata → reconciliar ops/inventario; si en previa → redeploy imagen `versionInt` > floor; **no** marcar ROLLED_BACK sin evidencia |
| **GATE_SKIPPED** | Sin flash; no bloquea solo por sí → no auto-retry | N/A para BLOCKED por skip; exclusión o **nuevo rollout** con audit | Corregir idle/proceso; no reencolar automático |
| Stuck **UPDATING** | Device.status | Evidencia T047 reconcile OK | No SQL manual como path primario |
| Stuck **PENDING_CONFIRMATION** | Watchdog | Expiración → TIMED_OUT luego fila TIMED_OUT | — |

Desbloqueo: transición auditada `BLOCKED` → `PAUSED` o `RUNNING` con `reason` + referencia a evidencia (ticket/nota), **sin** secretos.

### 4.3 Rollback operativo

1. `pause` o quedar `BLOCKED`,  
2. imagen correcta con `versionInt` **estrictamente mayor** al floor del device,  
3. factory solo T015.

---

## 5. Observabilidad y auditoría

| Acción | Metadata (sin secretos) |
|--------|-------------------------|
| rollout.create / pause / resume / cancel / promote / unblock | `rolloutId`, `firmwareId`, `version`, `versionInt`, `tenantId`, `channel`, `reason`, estado control |
| deploy / skip por device | `updateId`, `deviceId`, `tenantId`, `status`, `detail` acotado |
| recovery / unblock | `fromStatus`, `evidenceRef`, `action` |

**Prohibido:** tokens download, URLs con secreto, passwords, PEM privadas.

Contadores por wave: CONFIRMED / GATE_SKIPPED / TIMED_OUT / ROLLED_BACK / FAILED / in-flight.

---

## 6. Idempotencia, ACL y exclusión mutua (T051)

| Tema | Decisión |
|------|----------|
| `updateId` | Único; terminal → no re-trigger destructivo; redeploy = nuevo `updateId` |
| ACL MQTT | Regresión; no debilitar; status solo del propio `deviceId` |
| Tenant isolation | ADMIN no cross-tenant (T042) |
| **1 RUNNING / tenant** | **Invariante transaccional/DB** (T051): unique parcial / lock transaccional al pasar a `RUNNING`; **no** solo validación de API |
| pause / resume / promote / unblock | **Idempotentes** y **serializados** (misma cola/tx por `rolloutId` o `tenantId`); doble pause = no-op; doble promote no duplica triggers |

---

## 7. Regresión 021 (T054) — sin mods 021/026

Invariantes: `start`/`stop`/`emergency_stop`; STOP idempotente heater/pump OFF; OTA no altera handlers (FR-009).  
T051–T053: **cero** diffs 021/026/Modbus. Suite de regresión en T054.

---

## 8. Orden post-aprobación

```text
T050 [x] → T051 (ACL, idempotencia, exclusión mutua DB, serialización control)
       → T052 (canary/waves, pause semántica, audit)
       → T053 (runbook + evidencia desbloqueo)
       → T054 (regresión 021)
```

**Stop conditions:** UI cosmético; debilitar ACL; audit con secretos; Secure Boot burn; diffs 021/026; auto-promote flota; downgrade remoto; auto-retry de `GATE_SKIPPED` en el mismo rollout.

---

## 9. Checklist OK humano (T050) — **APROBADO**

- [x] **Cohorte congelada:** `tenant + firmware + targetDeviceIds` al create; W1 = `min(3, max(1, ceil(5% elegibles)))` sobre elegibles excl. W0; un device una vez (§2.1–2.2)
- [x] **Estados/contabilidad:** `GATE_SKIPPED` ≠ éxito ≠ in-flight, sin auto-retry; `FAILED`/`ROLLED_BACK` bloquean; `TIMED_OUT` → revisión; control `BLOCKED` (§2.3–2.5)
- [x] **Exclusión mutua:** 1 `RUNNING`/tenant como invariante DB + pause/promote/resume/unblock idempotentes y serializados (§6) — impl en T051
- [x] **Pause:** no triggers nuevos; no iniciar PENDING no enviados; in-flight terminan sin cancel/reinicio (§3.1)
- [x] **Recovery:** `versionInt` estrictamente > floor; sin downgrade remoto; evidencia humana por estado bloqueado (§4)
- [x] Audit/observabilidad (§5) y plan 021 (§7)
- [x] No despliegue masivo hasta promote explícito post-T052/T053

**T050 cerrado. T051 autorizado.**
