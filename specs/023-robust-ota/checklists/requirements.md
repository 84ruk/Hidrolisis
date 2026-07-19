# Checklist: 023-robust-ota requirements

**Feature**: `023-robust-ota`
**Spec**: [../spec.md](../spec.md)
**Date**: 2026-07-18 · **Actualizado T060**: 2026-07-19
**HEAD evidencia**: `5cb86a8`
**Artefacto release**: [../T060_RELEASE_READINESS.md](../T060_RELEASE_READINESS.md)

Leyenda: `[x]` = satisfecho con evidencia | `[ ]` = pendiente | `[N/A]` = fuera de alcance explícito

**PASS checklist ≠ autorización de piloto/producción** (ver T060 §0 y T061).

---

## Alcance y separación

- [x] CHK001 Spec declara OTA robusta ESP32 como alcance principal
- [x] CHK002 Non-goals incluyen Modbus / movimiento / B-06 / Pre-Motion
- [x] CHK003 Non-goals incluyen 021 STOP heater-pump
- [x] CHK004 Non-goals incluyen provisioning general F3/F3A
- [x] CHK005 Secure Boot / Flash Encryption marcados como feature/factory separada
- [x] CHK006 Plan prohíbe editar 026/021/código en slice 023-A

## Modelo de amenaza

- [x] CHK010 Imagen alterada cubierta (hash + TLS)
- [x] CHK011 Manifest replay/downgrade cubierto (versionInt + expiry TBD)
- [x] CHK012 URL/token filtrado cubierto (TTL/no log; detalle TBD)
- [x] CHK013 Dispositivo equivocado cubierto (binding deviceId)
- [x] CHK014 Actualización interrumpida cubierta (abort / slot intacto)
- [x] CHK015 Boot fallido cubierto (rollback / no markBootValid)
- [x] CHK016 Estado backend/edge desactualizado cubierto (estados + watchdog)
- [x] CHK017 Firma ≠ sustituto de TLS explícito

## Manifest firmado

- [x] CHK020 Campos firmados obligatorios ADR-B1: schemaVersion, keyId, target, channel, version, versionInt, updateId, deviceId, artifactRef, sizeBytes, sha256, issuedAt, expiresAt (+ signature aparte)
- [x] CHK021 Firma: material `name=value\n` orden fijo; ECDSA P-256 SHA-256; DER hex minúscula; URL/token no firmados; host HTTPS allowlist
- [x] CHK022 Raíz embebida = fase intermedia; NVS solo keyset secundario verificado; Secure Boot = adversario físico
- [x] CHK023 Algoritmo/librería documentados en ADR-B1 (ECDSA P-256 / node:crypto / mbedTLS)
- [x] CHK024 Recovery downgrade remoto prohibido (decisión/contrato T015; `OTA_RECOVERY_VERSION_POLICY.md`) — excepción solo USB/UART + reconcile explícito
- [x] CHK025 Gate `time_valid` + ventana `issuedAt≤now<expiresAt`; sin hora → no flash
- [x] CHK026 Healthcheck local (safe I/O, NVS, watchdog cycles) ≠ Wi‑Fi/MQTT; `timed_out` ≠ rollback
- [x] CHK027 `ConfirmedOtaState` (versionInt compilado, updateId, imageSha256) + brownout recovery documentado
- [x] CHK028 Rollback: “habilitado en SDK usado; pendiente prueba S3 no productivo” (no “confirmado en campo”)
- [x] CHK029 Vector golden verificado en mbedTLS host/native (023-B1a; Node verify-only)
- [x] CHK030a Orden boot-confirmation: health → local confirm → remote (023-B1a; sin flash)
- [x] CHK032b Safe I/O bootstrap OFF compile-time antes de NVS/PENDING (023-B1b)
- [x] CHK032c NvsLoadStatus tipado; corrupción ≠ defaults OK (023-B1b)
- [x] CHK032d PENDING_VERIFY: health OK→markValid; FAIL→invalid+reboot (023-B1b)

## Anti-rollback y boot

- [x] CHK030 Rechazo de versionInt no estrictamente superior (también recovery remoto; decisión/contrato T015)
- [x] CHK031 OTA partition + rollback real exigidos
- [x] CHK032 Healthcheck local antes de markBootValid; MUST NOT depender de MQTT/Wi‑Fi
- [x] CHK033 Desconocido/fallo local → no markBootValid
- [x] CHK035 Confirmación remota posterior/separada; `timed_out` = remoto no confirmado ≠ rollback garantizado
- [x] CHK034 Timeouts (decisión/contrato): confirm remota 15 min (T025); frescura elegibilidad ≤ 90 s (T014); TTL token aún afinable (T012 residual) — enforce frescura/gates = T040–T045

## Gates operativos

- [x] CHK040 Backend solicita solo si idle + fresco según `receivedAt` server-side (≤ 90 s) — enforce T041/T042 + `ota-eligibility-gate.spec.ts`
- [x] CHK041 Edge revalida idle/active/unknown local antes de flash — enforce T043/T044 + `test_ota_local_revalidate`
- [x] CHK042 Activo / snapshot viejo / unknown → `GATE_SKIPPED` / `gate_skipped` — enforce T041–T044
- [x] CHK043 Fuente = `otaEligibility` del edge; backend conserva `receivedAt`. Sin crear `Device.agitatorIntentActive` como escritura; razón `agitator_intent_active` solo lectura
- [x] CHK044 sensorMode bloqueo adicional; nunca gate de movimiento
- [x] CHK045 Update limpia intención; no auto-resume — `OTA_POST_UPDATE_NO_AUTO_RESUME_CONTRACT.md` + T045

## Deployment y auditoría

- [x] CHK050 Estados: queued, gate_skipped, downloading, verifying, pending_confirmation, confirmed, timed_out, rolled_back, failed
- [x] CHK051 Tenant isolation, canary, pause/resume, recovery descritos — Phase 5 + T051–T053
- [x] CHK052 Audit con updateId/version/device/tenant/reason; sin secretos — `ota-rollout.audit.spec.ts` + sealed outbox
- [x] CHK053 ACL MQTT regresionada con tests — `mosquitto-acl.spec.ts`, `mqtt-tenant-acl.spec.ts` (device solo su namespace; sin `ota/#`)
- [x] CHK054 Idempotencia deploy/`updateId` con tests — `ota-claim-pause.spec.ts`, dispatcher replay, W0 `uniqueUpdateIdCount=1`

## Aceptación / tests

- [x] CHK060 Tests manifest/firma/hash/anti-rollback — lab DUT 2026-07-19; Phase 3 T031–T034
- [x] CHK061 Tests gates backend y firmware — T041–T044; eligibility + local revalidate
- [x] CHK062 Tests confirmación / timeout / rollback — `ota-confirm.e2e-spec.ts` + B1c PASS_ROLLBACK
- [x] CHK063 Tests ACL, tenant, idempotencia — CHK053 + CHK054 + `ota-deploy-tenant.spec.ts`
- [x] CHK064 tasks.md incluye Gate y “Detenerse si” por tarea de impl

## Decisiones diferidas (parcialmente cerradas en ADR-B1)

- [x] CHK070 Algoritmo de firma elegido y documentado (ECDSA P-256)
- [x] CHK071 Librería de firma elegida (node:crypto + mbedTLS)
- [x] CHK072 Serialización canónica congelada (líneas + artifactRef)
- [x] CHK073 Timeouts: confirm remota 15 min; frescura ≤ 90 s; HTTP inactivity; TTL token residual T012
- [x] CHK074 Fuente autoritativa idle edge congelada — `OTA_ELIGIBILITY_SNAPSHOT_DECISION.md`; enforce T040–T045
- [x] CHK075 Verify mbedTLS del vector golden en lab — `pio test -e native -f test_ota_manifest_verify` PASS
- [x] CHK076 Prueba controlada rollback en ESP32-S3 no productivo
- [x] CHK076a Protocolo B1c + env lab_ota_health_fail + telemetría slot/estado
- [x] CHK076b Clasificación PASS_ROLLBACK / INCONCLUSIVE_TOOLCHAIN / FAIL_ROLLBACK / ABORT_RECOVERED
- [x] CHK076c `verifyRollbackLater()`=true (OtaArduinoRollbackDefer); lab 2026-07-19 PASS_ROLLBACK

## Criterio documental / autorización de slices

- [x] CHK080 `spec.md` / `plan.md` / `tasks.md` / `checklists/requirements.md` presentes
- [x] CHK081 Revisión humana T003 completada (precisiones raíz/campos/recovery/frescura/boot)
- [x] CHK082 Autorización explícita para 023-B / slices de código — cadena T020 → T030 → T040 → T050 en `tasks.md` con Gates OK humano

## Release readiness (T060)

- [x] CHK090 Artefacto `T060_RELEASE_READINESS.md` con commits, migraciones, contratos, W0, secretos, criterios PR/migrate/rollback
- [x] CHK091 W0 lab PASS documentado; W1/W2 **no** autorizados
- [x] CHK092 Production: `SECRETS_AT_REST_KEY` obligatoria; `OTA_ROLLOUT_DISPATCH_ENABLED` default false
- [x] CHK093 Checklist PASS **no** implica piloto/producción — `AGENTS.md` + `T061_LIMITS.md` + `spec.md` §16

---

## Estado global checklist

| Métrica | Valor |
|---------|-------|
| Ítems `[x]` | todos los CHK listados arriba |
| Ítems `[ ]` abiertos en este archivo | **0** |
| Residual fuera de checklist | **T012** (TTL token); **W1/W2**; HIL eléctrico; ops productivas (ver T061) |
| Status | **PASS** (requisitos 023) · **NO-GO** producción / W1+ |
