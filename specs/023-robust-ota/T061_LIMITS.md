# T061 — Límites: 023 no equivale a “planta lista”

**Fecha:** 2026-07-19
**Gate:** T060 `[x]` (`41b0e03`)
**Alcance:** solo documentación · **sin** cambios de código · **sin** despliegue · **sin** W1/W2

---

## 1. Afirmación normativa

```text
Checklist PASS + W0 lab PASS  ≠  piloto industrial
                              ≠  producción
                              ≠  W1 / W2 / flota
                              ≠  “planta lista”
```

Cerrar 023 (requisitos + impl T020–T054 + T060) demuestra **OTA robusta verificable en lab** bajo isolation. **No** demuestra readiness de planta, seguridad eléctrica de proceso, ni operación productiva.

Referencias: `T060_RELEASE_READINESS.md` §0 · `AGENTS.md` · `checklists/requirements.md` CHK093.

---

## 2. Qué queda fuera / residual

| Área | Por qué el NO-GO sigue |
|------|------------------------|
| **T012** | TTL de token de descarga aún afinable vs ventana de manifest; no congelar “prod defaults” sin decisión |
| **W1 / W2** | Cohorte multi-device, promote manual, OK humano, potencia aislada; W0 de 1 DUT no sustituye |
| **Validación eléctrica / HIL** | Arranque bajo carga, heaters/pumps, paradas, interferencia EMI, brownout real — no cubiertos por Jest/native OTA |
| **Operaciones productivas** | SOP, LOTO, turnos, on-call, ventanas de mantenimiento, rollback con stock de imagen, comunicación a planta |
| **Secure Boot / Flash Encryption / eFuse** | Feature/factory distinta (`SECURITY_HARDWARE_PLAN`) |
| **021 / 026 / Modbus / B-06** | Explicitamente fuera; regresión 021 ≠ certificación de proceso completo |
| **Dispatch flag** | `OTA_ROLLOUT_DISPATCH_ENABLED` default **false**; on solo ventana autorizada |

---

## 3. Qué sí está cerrado (sin malinterpretar)

- Contratos firma, gates, confirm/rollback, canary control plane, sealed outbox, runbook recovery.
- Lab **W0** PASS (1 membership, 1 `updateId`, CONFIRMED, flag off).
- Criterios documentados de PR / migrate / rollback ops (T060 §6) — **gates**, no licencia de flota.

---

## 4. Condiciones para retirar el NO-GO (mínimo)

Retirar el NO-GO de **producción** o de una wave exige **todos** los aplicables:

### 4.1 Por wave (W1 luego W2)

1. OK humano escrito (ticket/bitácora) nombrando wave, cohorte `deviceId[]`, firmware `versionInt`, aislamiento de potencia.
2. Rollout con memberships congeladas para esa wave (no reutilizar solo el W0 de 1 DUT).
3. Criterios Phase 5 §2.5: wave en `CONFIRMED` (o excluded auditado); sin `BLOCKED` abierto.
4. Flag dispatch on **solo** durante la ventana; off al cerrar; evidencia de un `updateId` por membership.
5. Bitácora + snapshot (mismo rigor que W0).

### 4.2 Antes de piloto / producción

1. `SECRETS_AT_REST_KEY` dedicada en el entorno; JWT no como at-rest.
2. `OTA_ROLLOUT_DISPATCH_ENABLED=false` en reposo; procedimiento de activación temporal.
3. Migraciones T060 §2 aplicadas con backup; smoke sin fan-out.
4. Evidencia de **validación eléctrica / HIL** (o waiver firmado con riesgo aceptado) para el perfil de máquina en alcance.
5. SOP operativo: pause/unblock (T053), recovery `versionInt` > floor (T015), contactos on-call.
6. T012 resuelto o waiver explícito del TTL token.
7. Autorización humana que cite este documento y declare el alcance (piloto N devices / planta / solo W1 lab).

**MUST NOT:** retirar NO-GO solo porque CI está verde o el checklist está en PASS.

---

## 5. Actualizaciones de artefacto

| Archivo | Cambio |
|---------|--------|
| `AGENTS.md` (repo root) | Nota permanente 023 ≠ planta lista |
| `spec.md` | §16 límites + status |
| `plan.md` | Puntero NO-GO |
| `tasks.md` | T061 `[x]` |
| `checklists/requirements.md` | CHK093 cerrado |

---

## 6. Stop conditions

Detenerse / revertir redacción si alguien afirma “planta lista”, “listo para flota” o “producción autorizada” basándose únicamente en 023/T060.
