# T051 — Precheck (schema / seams / tests)

**Fecha:** 2026-07-19  
**HEAD base:** `68b8e1d` (+ docs T050 uncommitted)  
**Contrato:** `PHASE5_ROLLOUT_RECOVERY_DECISION.md`

## Hallazgos

| Área | Estado actual | Gap T051 |
|------|---------------|----------|
| `OtaDeployment` | Por device; sin `rolloutId` | Enlace opcional a rollout + membership |
| Rollout / cohortes | No existe modelo | `OtaRollout` + `OtaRolloutMembership` |
| Estados control | N/A | `DRAFT\|RUNNING\|PAUSED\|BLOCKED\|COMPLETED\|CANCELLED` |
| 1 RUNNING/tenant | N/A | Unique index parcial Postgres |
| Endpoints | Solo deploy unitario `/ota/:id/deploy/:deviceId` | Control plane create/start/pause/resume/promote **sin** fan-out MQTT masivo |
| ACL MQTT | Fuera de este slice de modelo (tests ACL = parte T051 si hay harness; si no, diferir payload ACL a follow-up dentro T051) | Idempotencia updateId ya parcialmente en deploy |
| Seams test | Jest unit + e2e OTA existentes | Policy pura + service mock Prisma + assert SQL unique |
| 021/026 | Intactos | **MUST** permanecer sin diff |

## Decisiones de impl (post-precheck)

1. Crear rollout en `DRAFT` congela `tenantId+firmwareId+targetDeviceIds+w0DeviceIds` y materializa memberships (wave/ordinal).
2. `start`: `DRAFT|PAUSED`→`RUNNING` bajo unique parcial; no publica triggers en lote.
3. `promote`: avanza `currentWave` solo con criterios; **cero** auto-promote; **cero** MQTT masivo en T051.
4. `pause`/`resume` idempotentes; resume desde `BLOCKED` rechazado.
5. Concurrencia: `maxInFlight` persistido (1 en W0/W1; ≤3 en W2 al promote).

## Fuera de T051 impl inmediata

- Publicar triggers / integrar `OtaService.deploy` en loop de cola (T052).
- Suite ACL MQTT broker (si no hay harness local) — follow-up explícito.
- Runbook evidencia unblock (T053).
- Commit documental T050 separado (según orden humana).

## Resultado post-impl (agente)

| Check | Resultado |
|-------|-----------|
| `prisma validate` | OK |
| unit ota-rollout.* | 34 PASS |
| e2e concurrent start | **PASS** — 2 start → 1 RUNNING + ConflictException |
| Unique parcial SQL | `ota_rollouts_one_running_per_tenant` + `tenant_id TEXT NOT NULL` |
| Fan-out MQTT en endpoints T051 | **0** (`mqtt.publish` + `deploy`) |
| Diff 021/026 | ninguno |

### Evidencia fixes REQUIRED

1. **tenant NOT NULL** — schema + SQL `"tenant_id" TEXT NOT NULL`; `requireNonEmptyTenantId`; SUPERADMIN debe pasar `tenantId`.
2. **exclusión mutua** — tx + FOR UPDATE + P2002→Conflict; e2e concurrent PASS.
3. **cohorte** — create en una tx con `tenantId`+`isAllowed`; `@@unique([rolloutId,deviceId])`; sin endpoint de mutar lista.
4. **FSM** — pause/resume/cancel/unblock; BLOCKED solo vía `unblock(reason)`.
5. **cero fan-out** — controller spec parametrizado + e2e `mockMqtt.publish` no llamado.
