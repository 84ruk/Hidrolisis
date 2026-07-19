# Tasks: 023-robust-ota

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)
**Prerequisites**: Revisión humana de la spec antes de cualquier tarea de implementación (T020+).
**Estado**: 023-A — T003 aprobado tras precisiones de seguridad; solo documentación. Casillas de implementación permanecen abiertas.

**Formato**: cada tarea incluye **Gate** y **Detenerse si**.

---

## Phase 0 — Spec Kit (023-A)

- [x] **T001** — Crear `specs/023-robust-ota/spec.md`
  - **Gate:** HEAD limpio; rama `023-robust-ota`; path 023 inexistente previo
  - **Detenerse si:** se editan archivos 026/021 o código productivo en este slice

- [x] **T002** — Crear `plan.md`, `tasks.md`, `checklists/requirements.md`
  - **Gate:** T001
  - **Detenerse si:** se congelan algoritmos/timeouts inventados como definitivos

- [x] **T003** — Revisión humana de 023-A (spec/plan/tasks/checklist)
  - **Gate:** T001–T002; precisiones: raíz inmutable, campos firmados congelados, no recovery-downgrade en A, frescura=`receivedAt` server, healthcheck local ≠ MQTT
  - **Detenerse si:** hay ambigüedad no marcada TBD; no autorizar 023-B ni código

---

## Phase 1 — Decisiones técnicas (023-B)

- [x] **T010** — Elegir algoritmo y librería de firma (doc de decisión)
  - **Gate:** T003 OK
  - **Artefacto:** `ADR-B1-crypto-boot-and-canonical-manifest.md` — ECDSA P-256 + SHA-256; Node `crypto` + mbedTLS; firma DER hex minúscula
  - **Detenerse si:** se elige sin threat-model review o sin path de rotación de claves; o se ancla “raíz” solo en NVS no verificada

- [x] **T011** — Definir serialización canónica del manifest
  - **Gate:** T010
  - **Artefacto:** ADR-B1 §3 + `vectors/GOLDEN_ECDSA_P256_V1.md` (campos incl. `artifactRef`; orden fijo `name=value\n`)
  - **Detenerse si:** el material firmado omite campos obligatorios ADR-B1 §3.1

- [ ] **T012** — Fijar timeouts: frescura (`receivedAt` backend), confirmación **remota**, TTL token
  - **Gate:** T003 OK
  - **Nota:** ADR-B1 propone 15 min manifest/token y 15 min confirm remota; **frescura de elegibilidad** documentada en T014 (**≤ 90 s** sobre `receivedAt`) — ver `OTA_ELIGIBILITY_SNAPSHOT_DECISION.md`. T012 **sigue abierta**: TTL token (default 60) aún afinable vs ventana manifest; este ítem no se cierra solo por la nota de frescura.
  - **Hecho (parcial T025):** confirmación remota → `timed_out` = **15 min** (`OTA_REMOTE_CONFIRM_TIMEOUT_MINUTES`, ADR-B1 §7).
  - **Detenerse si:** se copian números “de ejemplo” sin justificación; o se usa hora del ESP32 para frescura backend; o `timed_out` se interpreta como rollback garantizado; o HTTP 60 s se trata como techo total de descarga

- [x] **T013** — Definir anclaje inmutable de raíz y rotación (cadena de confianza; NVS solo secundario verificado)
  - **Gate:** T010
  - **Artefacto:** ADR-B1 §8 — raíz embebida = fase intermedia (no adversario físico); Secure Boot = requisito industrial separado
  - **Detenerse si:** rotación requiere reflash masivo sin plan recovery; o NVS se trata como raíz equivalente

- [x] **T014** — Definir fuente autoritativa del snapshot edge “idle” (estado local idle/active/unknown)
  - **Gate:** T003 OK; coordinación explícita con dueños de telemetría/026 **sin** implementar Modbus aquí
  - **Hecho:** `OTA_ELIGIBILITY_SNAPSHOT_DECISION.md` — `otaEligibility` idle\|active\|unknown; edge = fuente; backend conserva/`receivedAt`; frescura ≤ 90 s; revalidación local antes de `Update.begin`; razones estables; solo lectura (no Modbus/021/órdenes).
  - **Detenerse si:** se propone `Device.agitatorIntentActive` sin diseño; o se usa `sensorMode` como gate de movimiento; o el edge “autoriza frescura” con su RTC

- [x] **T015** — [P] Documentar recovery downgrade policy (o confirmar prohibición permanente)
  - **Gate:** T003 OK; cadena de confianza T013
  - **Hecho:** `OTA_RECOVERY_VERSION_POLICY.md` — OTA remota (incl. recovery) solo `versionInt` estrictamente mayor al floor `ConfirmedOtaState`; sin borrar/reducir floor por red; corrección = imagen superior; excepción = USB/UART + bitácora + integridad + reconcile explícito; sin factory/Secure Boot aún.
  - **Detenerse si:** se permite downgrade en impl antes de cerrar esta decisión

**Checkpoint 023-B**: decisiones documentadas; aún sin obligación de código.

---

## Phase 2 — Confirmación, rollback y estados (impl)

- [x] **T020** — Autorizar slice de implementación “confirmación/rollback”
  - **Gate:** T003 + (recomendado T012); OK humano de slice
  - **Hecho:** autorizado en sesión lab/backend 2026-07-19 (FW T023–T024 + BE T021–T022)
  - **Detenerse si:** el PR mezcla firma+gates+canary+Modbus

- [x] **T021** — [P] Tests: máquina de estados `pending_confirmation` / `confirmed` / `timed_out` / `rolled_back`
  - **Gate:** T020
  - **Hecho:** `test/unit/ota-deploy-status.machine.spec.ts` + `ota-deploy-status.machine.ts`
  - **Detenerse si:** test afirma SUCCESS sin evento de confirmación

- [x] **T022** — Backend: persistir/mapear estados normativos §8 (migración solo con OK; test DB primero)
  - **Gate:** T021
  - **Hecho:** enum Prisma + migración `20260719103000_ota_deploy_status_023` (aditiva); `OtaService.handleOtaStatus` vía máquina. **Migración no aplicada a prod** sin orden humana.
  - **Detenerse si:** se aplica migración a producción sin orden humana

- [x] **T023** — Firmware: habilitar rollback bootloader **real** (sdkconfig); healthcheck **local** antes de `markBootValid` (MUST NOT depender de MQTT/Wi‑Fi)
  - **Gate:** T020
  - **Hecho (banco 2026-07-19):** `verifyRollbackLater` + PENDING_VERIFY + health B1b + `PASS_ROLLBACK` (CHK076). Ver `lab-runs/2026-07-19-b1c-bitacora.md`.
  - **Detenerse si:** solo se añade `-D` macro sin CONFIG real; markBootValid al inicio de setup; o pérdida de red provoca rollback de imagen sana

- [x] **T024** — Firmware: publicar confirmación remota **después** del healthcheck local; reportar rolled_back/failed locales
  - **Gate:** T023
  - **Hecho:** `OtaRemoteConfirmStore` (NVS) + `flushPendingRemoteStatus` → `success`/`error`+`rolled_back_local_health` tras MQTT; markBootValid no espera red.
  - **Detenerse si:** se reutiliza STOP/021 topics o comandos de proceso; o se acopla markBootValid a “MQTT up”

- [x] **T025** — Backend watchdog → `timed_out` = remoto no confirmado (valor de T012); no inferir rollback automático
  - **Gate:** T022, T012
  - **Hecho:** timeout 15 min ADR-B1; detail `remote_confirmation_timed_out`; no `otaFailureCount` / no afirma rollback. Migración `20260719114500_ota_pending_confirmation_at` (local OK; prod solo con orden humana). **T047:** mutación movida a `OtaConfirmationWatchdog` → `OtaStatusCoordinator.applyWatchdogTimeout`; `OtaService` solo lista vía `findExpiredPendingConfirmations`.
  - **Detenerse si:** timeout hardcodeado distinto al documentado; o `timed_out` se documenta como “device rolled back”

- [x] **T026** — E2E: confirmación OK; timeout; regresión sin MQTT de movimiento
  - **Gate:** T022–T025
  - **Hecho:** `test/e2e/ota-confirm.e2e-spec.ts` — CONFIRMED / TIMED_OUT (≠ rollback) / ROLLED_BACK; assert sin publish a `/command` ni topics de proceso.
  - **Detenerse si:** falla aislamiento o se toca 021

---

## Phase 3 — Manifest firmado + integridad (impl)

- [x] **T030** — Autorizar slice “manifest firmado”
  - **Gate:** T010–T013; OK humano
  - **Hecho:** OK formal 2026-07-19 **con ConfirmedOtaState obligatorio** (no aceptar solo `FIRMWARE_VERSION_INT`). Sin Secure Boot/eFuse/021/idle.
  - **Detenerse si:** Secure Boot/eFuse se cuelan en el mismo PR

- [x] **T031** — [P] Tests: firma válida/inválida; alteración de campo; hash mismatch; anti-rollback versionInt
  - **Gate:** T030
  - **Hecho (lab 2026-07-19):** golden Node/mbedTLS + DUT firma válida end-to-end + DUT firma inválida sin flash; anti-rollback vía `ConfirmedOtaState` (floor promovido a 10002). Hash mismatch / field mutate cubiertos en unitarios golden.
  - **Detenerse si:** tests asumen librería no decidida en T010

- [x] **T032** — Backend: emitir manifest firmado en trigger (TLS URL)
  - **Gate:** T031
  - **Hecho (lab 2026-07-19):** sign + self-verify + allowlist + `OTA_BASE_URL` LAN; deploy `1.0.2` → device VERIFYING…CONFIRMED. Lab HTTP permitido fuera de prod.
  - **Detenerse si:** token/secreto aparece en audit o logs

- [x] **T033** — Firmware: verificar firma + SHA-256 + ConfirmedOtaState antes de `Update.begin`
  - **Gate:** T031, T013
  - **Hecho (lab 2026-07-19):** verify-before-download; SHA streaming; pending→confirmed post-health; firma inválida no flashea. Bitácora: `lab-runs/2026-07-19-signed-ota-bitacora.md`.
  - **Detenerse si:** se flashea tras fallo de firma; o anti-rollback solo usa `FIRMWARE_VERSION_INT`

- [x] **T034** — E2E/contrato: deviceId mismatch; expiry; versionInt ≤ confirmed; lab key alignment
  - **Gate:** T032–T033
  - **Hecho (lab 2026-07-19):** e2e firmado + alignment FILE/lab.h; ConfirmedOtaState floor ejercido (10002). deviceId/expiry unit+e2e previos. Política anti-downgrade remota: T015 / `OTA_RECOVERY_VERSION_POLICY.md`.
  - **Detenerse si:** downgrade aceptado antes de T015
---

## Phase 4 — Gates operativos (impl)

- [x] **T040** — Autorizar slice “gates idle/fresco”
  - **Gate:** T014; OK humano
  - **Hecho (T040.2, 2026-07-19):** matriz FSM/señales + invalidación fail-closed de snapshot + precedencia congeladas en `OTA_ELIGIBILITY_SNAPSHOT_DECISION.md`; commit documental de autorización.
  - **Detenerse si:** se implementa `agitatorIntentActive` sin decisión T014; o se edita lógica Modbus 026

- [x] **T040a** — Función pura de derivación edge (`otaEligibility`) + tests native
  - **Gate:** T040 (autorización del slice) + matriz T040.2 en `OTA_ELIGIBILITY_SNAPSHOT_DECISION.md` §6
  - **Alcance:** solo firmware puro + `firmware/test/…` native; sin Prisma, NestJS, MQTT ACL, 021 ni 026
  - **Contrato:** enum `ReactorState` (nunca `reactorStateStr`); `idle` ⇒ `reasons []`; `active`/`unknown` ⇒ ≥1 razón; commissioning → `active` + `commissioning_active` (+ `edge_state_active` si proceso/salida activa); no emitir `agitator_intent_active` hasta path 026 real
  - **Hecho (2026-07-19):** `OtaEligibility.h` + `test_ota_eligibility` — 19 native tests PASSED. Sin wire a HB/`main.cpp` aún.
  - **Detenerse si:** se inventa idle para PRECHECK; se usa string de estado; se toca Modbus/021/026

- [x] **T041** — [P] Tests backend: idle fresco → trigger; activo/viejo/desconocido → `gate_skipped`
  - **Gate:** T040
  - **Nota:** T041 permanece como tests backend del gate; **no** se renombra. T040a es subtarea edge/native paralela bajo el mismo slice.
  - **Hecho (2026-07-19):** `test/unit/ota-eligibility-gate.spec.ts` — RED verified pre-T042: 2 PASS / 3 expected gate failures (active, unknown, stale); deterministic 90 s boundary. Sin módulo productivo de gate; enforce/persistencia/tenant = T042.
  - **Detenerse si:** gate usa solo `sensorMode` como idle

- [x] **T042** — Backend: enforce gate antes de publish trigger + tenant isolation
  - **Gate:** T041
  - **Contrato snapshot (T040.2):** heartbeat sin campo o con elegibilidad inválida **invalida de inmediato** el snapshot OTA previo (no conserva `idle` anterior); `lastSeenAt` se actualiza igual
  - **Hecho (2026-07-19):** 95 PASS; T041 gate 5/5 PASS; Prisma validate PASS; snapshot fail-closed, tenant isolation y zero-MQTT gate skip
  - **Detenerse si:** ADMIN cross-tenant puede deploy

- [x] **T043** — [P] Tests firmware: revalidación local → `GATE_SKIPPED` sin flash
  - **Gate:** T040 (y preferible T040a para reutilizar la función pura)
  - **Hecho (2026-07-19):** 11 native PASS; pre-Update.begin contract; TOCTOU idle→active skips with zero begin calls
  - **Detenerse si:** skip no es fail-closed

- [x] **T044** — Firmware: revalidar gates; `sensorMode` bloqueo adicional opcional
  - **Gate:** T043
  - **Hecho (2026-07-19):** gate pre-Update.begin; OtaEligibility::derive; skipped+detail; pio run -e dev SUCCESS; T040a/T043 native PASS
  - **Detenerse si:** sensorMode se documenta como gate de movimiento

- [x] **T045** — Post-update: limpiar intención de agitación; prohibir auto-resume (contrato + test)
  - **Gate:** T044
  - **Hecho (2026-07-19):** post-update no-auto-resume contract; 2/2 post-update boot PASS; 2/2 actuator safe-begin PASS
  - **Detenerse si:** se reanuda setpoint no-cero tras OTA automáticamente

- [x] **T046** — Firmware: publicar otaEligibility (+ reasons) en heartbeat existente
  - **Gate:** T045 (contratos T040a / T042)
  - **Alcance:** edge only; topic/QoS/ACL heartbeat sin cambio; reutilizar `OtaEligibility::derive` + collector compartido; fail-closed `unknown`+`edge_state_unknown` si fuentes null o `!runtimeReady`; no publicar `receivedAt` (lo genera T042)
  - **Hecho (2026-07-19):** 6/6 heartbeat eligibility native PASS; 19/19 eligibility PASS; 11/11 local revalidate PASS; dev build PASS; max payload 396/512 B
  - **Detenerse si:** se publica `idle` sin sources; se toca Prisma/ACL/021/026; se inventa `receivedAt` en edge

- [x] **T047** — Backend: reconciliar `Device.status` tras OTA terminal (sin carrera UPDATING sticky)
  - **Gate:** T042; OK humano T047a (sin `forwardRef`; sin migración)
  - **Diseño:** `PerDeviceAsyncQueue` + `FOR UPDATE`; `OtaStatusCoordinator` único `@OnEvent(OTA_STATUS)`; `OtaConfirmationWatchdog` separado; `applyOtaStatus` / `applyOtaDeviceStatus` misma `Prisma.TransactionClient`; presencia-aware post-terminal; HB `reconcileStickyUpdating`; 2ª réplica watchdog no-op si ya no `PENDING_CONFIRMATION`
  - **Hecho (2026-07-19):** ciclo `OtaService` ↔ coordinator eliminado; tests cola/coordinator/watchdog; e2e T026 vía watchdog
  - **Detenerse si:** se introduce `forwardRef`; transacciones independientes entre deployment y device; o se “arregla” sticky solo con SQL manual

- [x] **T048** — Firmware: perfil OTA piloto sensorless (`AllowCommissioningWhenOtherwiseIdle`)
  - **Gate:** T044, T046; OK humano
  - **Regla:** Normal = commissioning bloquea OTA. Piloto firmado (`lab_ota_sensorless` + `PILOT_SENSORLESS_OTA=1`) = commissioning puede ser `idle` solo si FSM IDLE/COMPLETE, heater OFF, pump inactiva, runtime listo. Fail-closed si proceso/salida/fuente nula/estado desconocido. Excepción **solo** compile-time (no MQTT/backend/NVS).
  - **Hecho (2026-07-19):** `CommissioningPolicy` en derive; `deriveFromSources` compartido HB+gate; env PlatformIO `lab_ota_sensorless`; contrato §6 actualizado; tests native T048
  - **Detenerse si:** se oculta commissioning poniendo `false`; se habilita en `dev`/`prod`/`lab_ota_signed`; o se configura por MQTT/NVS

- [x] **T049** — Firmware: `pumpMqtt` mid-OTA + sesión no reentrante (TOCTOU / concurrencia MQTT)
  - **Gate:** T044, T048; OK humano; ver `T049_MQTT_PUMP_DURING_OTA_REVIEW.md`
  - **Por qué no es T048:** `pumpMqtt()` cambia comportamiento productivo (drenar MQTT desde el callback OTA bloqueante). Es slice de concurrencia, no solo política piloto.
  - **Alcance:**
    - Ventana `pumpMqtt` pre-`Update.begin` + revalidación mid-download
    - `OtaSessionGate`: segundo `ota/trigger` → `skipped`/`ota_in_progress` sin otra descarga
    - START/STOP (command path) atendibles durante descarga; no inician OTA
    - Piloto: commissioning + fase/salida activa → razón primaria `edge_state_active`
    - Evidencia lab: camino permitido 1.0.5 (idle→CONFIRMED) ≠ TOCTOU; TOCTOU PASS = 1.0.5→1.0.6 skip `edge_state_active`
  - **Hecho (2026-07-19):** pump commands-only; `OtaSessionGate` RAII; ingress bloquea config/credentials/ota; native 9/9 session_gate; TOCTOU lab PASS; OK humano
  - **Detenerse si:** se permite OTA concurrente/recursiva; se toca 021/026/backend ACL; o se confunde apply 1.0.5 con PASS de carrera

---

## Phase 5 — Canary, ACL, idempotencia, recovery (impl)

- [x] **T050** — Autorizar slice rollout/recovery (precheck + definición Phase 5)
  - **Gate:** Phase 4/4b cerrada (`68b8e1d`); OK humano sobre `PHASE5_ROLLOUT_RECOVERY_DECISION.md`
  - **Hecho (2026-07-19):** artefacto T050 aprobado con fixes: cohorte congelada + W1 determinista; contabilidad + `BLOCKED`; exclusión mutua DB; pause semántica; recovery `versionInt`>floor + evidencia de desbloqueo. **T051 autorizado.** Sin despliegue masivo.
  - **Detenerse si:** rollout incluye UI cosméticos; se autoriza flota completa sin canary; o se toca 021/026 en el precheck

- [x] **T051** — [P] Modelo rollout + exclusión mutua DB + tests (+ audit control plane)
  - **Gate:** T050 `[x]` · **autorizado** · OK humano fixes + audit
  - **Contrato:** `PHASE5_ROLLOUT_RECOVERY_DECISION.md` §6; precheck `T051_ROLLOUT_PRECHECK.md`
  - **Hecho (2026-07-19):** `OtaRollout`/`Membership` + unique parcial RUNNING/tenant; FSM + unblock; create tx tenant+isAllowed; e2e concurrent PASS; audit durable create/start/pause/resume/promote/cancel/unblock (`rolloutId`+`tenantId`+actor; `reason` en unblock); **cero** MQTT fan-out. Wire deploy←membership = T052.
  - **Detenerse si:** se debilitan ACL; exclusión solo en API; triggers masivos; audit con secretos

- [x] **T052** — Dispatcher canary: membership → deployment → trigger
  - **Gate:** T051 `[x]`; OK humano `T052_DISPATCHER_DESIGN.md` §11 **aprobado**
  - **Impl test-first (2026-07-19):** seams create/publish; outbox claim; bridge post-T047; flag **default false**
  - **Review riesgos:** `triggerPayloadSealed` AES-GCM; `SECRETS_AT_REST_KEY` obligatorio en prod; create+CLAIMED atómico; bridge durable; maxInFlight CLAIMED∪non-terminal
  - **W0 lab PASS (2026-07-19):** bitácora + evidencia `lab-runs/2026-07-19-t052-w0-{bitacora,evidence}.*` — updateId único CONFIRMED / FW 1.0.7; outbox PUBLISHED; device ONLINE; flag off; **sin W1/W2**
  - **Detenerse si:** payload en claro; JWT-as-key en prod; huérfanos deployment; W1/W2; secretos en audit/logs/HTTP

- [x] **T053** — Runbook recovery: `TIMED_OUT` / `ROLLED_BACK` / `FAILED` / `GATE_SKIPPED` / stuck; evidencia de desbloqueo `BLOCKED`; factory **referenciado** (T015)
  - **Gate:** T052 `[x]`
  - **Hecho (2026-07-19):** `T053_RECOVERY_RUNBOOK.md`; tests pause/resume in-flight; claim PAUSED→null; bridge FAILED/TIMED_OUT/ROLLED_BACK/GATE_SKIPPED/CONFIRMED; replay mismo `updateId`
  - **Contrato:** §4 — `versionInt` > floor; sin downgrade remoto
  - **Detenerse si:** recovery exige Secure Boot burn o downgrade remoto

- [x] **T054** — Regresión explícita: 021 command path; no diffs Modbus/B-06/021/026
  - **Gate:** T052 + T053
  - **Hecho (2026-07-19):** `ota-t054-021-regression.spec.ts` (handlers START/STOP/EMERGENCY_STOP; Phase5 sin diffs firmware command); `summarizeWaveCohortCounts` + `get` → `waveCohortCounts`/`inFlightCount`; evidencia W0 `uniqueUpdateIdCount=1`
  - **Contrato:** §7 — solo tests/verificación; cero diffs 021/026
  - **Detenerse si:** cualquier cambio a 021 o handlers STOP heater/pump

---

## Phase 6 — Cierre documental

- [x] **T060** — Actualizar checklist requirements a PASS con evidencia de tests
  - **Gate:** fases de impl acordadas completas (T001–T054; residual T012 documentado)
  - **Hecho (2026-07-19):** `T060_RELEASE_READINESS.md` + `checklists/requirements.md` → **PASS** requisitos 023 con evidencia; criterios explícitos PR / migrate prod / rollback ops; W0 PASS; **NO-GO** W1/W2/producción; secretos (`SECRETS_AT_REST_KEY` prod-required, dispatch default false)
  - **Detenerse si:** se marca DONE sin evidencia — *no aplica*; PASS ≠ planta lista (T061)

- [x] **T061** — Nota en AGENTS/spec: 023 no autoriza piloto/producción solo por OTA OK
  - **Gate:** T060 `[x]` (`41b0e03`)
  - **Hecho (2026-07-19):** `AGENTS.md` + `T061_LIMITS.md` + `spec.md` §16 + puntero en `plan.md`; residual T012 / W1+ / HIL eléctrico / ops productivas; condiciones §4 para retirar NO-GO; **sin** código ni despliegue
  - **Detenerse si:** se afirma “planta lista” por OTA robusta — *norma: prohibido*

---

## Dependency graph (resumen)

```text
T001–T003 (023-A)
    └─ T010–T015 (023-B)
         ├─ T020–T026 (confirm/rollback)
         ├─ T030–T034 (manifest)  [needs T010–T013]
         ├─ T040 (authorize gates) [needs T014 + T040.2 matrix]
         │    ├─ T040a (pure derive + native tests)
         │    ├─ T041–T042 (backend gate tests + enforce)
         │    ├─ T043–T046 (edge revalidate + eligibility HB)
         │    ├─ T047 (Device.status reconcile / no sticky UPDATING)
         │    ├─ T048 (piloto sensorless AllowCommissioningWhenOtherwiseIdle)
         │    └─ T049 (pumpMqtt mid-OTA + OtaSessionGate / TOCTOU)
         └─ T050 (PHASE5_ROLLOUT_RECOVERY_DECISION) → T051 [x]
              → T052 (T052_DISPATCHER_DESIGN → impl tras OK) → T053–T054
              └─ T060–T061
```

---

## Out of scope task markers

No crear tareas en este archivo para: Modbus write, B-06, Pre-Motion, 021, SoftAP/provision claim, Secure Boot eFuse, UI marketing.
