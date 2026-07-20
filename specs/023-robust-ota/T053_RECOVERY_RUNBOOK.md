# T053 — Runbook de operación y recuperación OTA (rollout)

**Contrato:** `PHASE5_ROLLOUT_RECOVERY_DECISION.md` §4  
**Gate:** T052 W0 PASS · flag `OTA_ROLLOUT_DISPATCH_ENABLED` default **false**  
**Prohibido:** Secure Boot burn · downgrade remoto · auto-retry `GATE_SKIPPED` · W1/W2 sin OK humano

---

## 1. Pause / resume con deployment in-flight

| Acción | Efecto |
|--------|--------|
| `POST …/rollouts/:id/pause` | Control → `PAUSED`. **No** cancela ni reinicia deployments in-flight. |
| Claim nuevo (`PENDING` → create) | **Bloqueado** mientras `status !== RUNNING`. |
| Replay CLAIMED (crash post-claim) | Permitido: completa el mismo `updateId` (in-flight, no trigger nuevo). |
| `resume` | → `RUNNING` (idempotente). Respeta unique 1 RUNNING/tenant. |

**Verificar:** device sigue reportando status MQTT; membership/bridge no se rompen; al resume no se crea segundo `updateId` para la misma membership.

---

## 2. Escenarios de recuperación (simulación / revisión)

| Escenario | Expectativa | Acción ops |
|-----------|-------------|------------|
| **Publish replay** (CLAIMED, `triggerPublishedAt` null) | Mismo `deploymentId`/`updateId`; stamp `PUBLISHED` | `dispatch-next` con flag on solo en lab |
| **Backend reiniciado** | `recoverPending` aplica bridges perdidos; CLAIMED stuck → replay | Arrancar backend; no SQL manual |
| **TIMED_OUT** | Bridge → rollout `BLOCKED` (`deployment_timed_out`) | Ver §3 fila TIMED_OUT |
| **FAILED** | Bridge → `BLOCKED` | Ver §3 |
| **ROLLED_BACK** | Bridge → `BLOCKED` | Ver §3 |
| **GATE_SKIPPED** | Membership `SKIPPED`; **no** BLOCKED solo por skip; **sin** auto-retry | Excluir device o **nuevo** rollout |
| **CONFIRMED** | Stamp `rolloutBridgeAppliedAt`; no BLOCKED | Contar cohorte; promote solo manual |

---

## 3. Desbloquear un rollout `BLOCKED`

1. **Leer** `blockedReason` + deployment `status`/`detail` + FW actual del device (HB).  
2. **Registrar evidencia** (ticket/nota): causa + lectura FW/slot; **sin** tokens/URLs/secretos.  
3. **Elegir target:** `PAUSED` (default seguro) o `RUNNING` (solo si se reanudará dispatch bajo control).  
4. `POST …/unblock` con `{ "target": "PAUSED"|"RUNNING", "reason": "<evidenceRef>" }` — audit durable.  
5. **Redeploy** si hace falta: nuevo `updateId` + imagen con `versionInt` **estrictamente mayor** al floor (`ConfirmedOtaState`).  
6. Factory USB/UART solo según **T015** — no implementado en este runbook; no borrar floor por API/MQTT.

### Matriz evidencia mínima (§4.2)

| Causa | Evidencia humana | Post-desbloqueo |
|-------|------------------|-----------------|
| FAILED | Log/`detail` + causa aceptada | Nuevo updateId + imagen > floor si aplica |
| ROLLED_BACK | Bitácora rollback + RCA | Imagen superior firmada |
| TIMED_OUT | FW actual + HB; ¿candidata sana o previa? | Reconciliar o redeploy; **no** marcar ROLLED_BACK sin evidencia |
| GATE_SKIPPED | N/A para unblock por skip | Nuevo rollout / exclusión |
| Stuck UPDATING | Reconcile T047 | No SQL primario |
| Stuck PENDING_CONFIRMATION | Watchdog → TIMED_OUT | Seguir fila TIMED_OUT |

---

## 4. Bridge membership / rollout

- Path: `OtaRolloutStatusBridge` post-T047 / watchdog / `recoverPending`.  
- **No** segundo `@OnEvent(OTA_STATUS)`.  
- Idempotente vía `rolloutBridgeAppliedAt`.  
- Verificar tras outcome: membership `dispatchState` coherente; control `BLOCKED` solo en FAILED/ROLLED_BACK/TIMED_OUT.

---

## 5. Checklist rápido lab

```text
[ ] Flag dispatch off salvo ventana autorizada
[ ] Pause mid-flight → in-flight termina; 0 claims nuevos
[ ] Resume → claim solo PENDING de la wave actual
[ ] Replay / restart → mismo updateId
[ ] FAILED|TIMED_OUT|ROLLED_BACK → BLOCKED + bridge stamp
[ ] GATE_SKIPPED → SKIPPED, sin BLOCKED, sin auto-retry
[ ] Unblock con reason auditado → PAUSED/RUNNING
[ ] Recovery image versionInt > floor (T015 factory si USB)
```
