# Checklist: 023-robust-ota requirements

**Feature**: `023-robust-ota`
**Spec**: [../spec.md](../spec.md)
**Date**: 2026-07-18
**Slice**: 023-A (documental)

Leyenda: `[x]` = satisfecho en el artefacto documental | `[ ]` = pendiente de 023-B/impl | `[N/A]` = fuera de alcance explícito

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
- [x] CHK034 Timeouts (decisión/contrato): confirm remota 15 min (T025); frescura elegibilidad ≤ 90 s (T014); TTL token aún afinable — enforce de frescura en gate = T040–T045
## Gates operativos

- [x] CHK040 Decisión/contrato (T014): backend MUST solicitar solo si idle + fresco según `receivedAt` server-side (≤ 90 s; no hora ESP32) — enforce/impl pendiente T040–T045
- [x] CHK041 Decisión/contrato (T014): edge MUST revalidar idle/active/unknown local antes de flash — enforce/impl pendiente T040–T045
- [x] CHK042 Decisión/contrato (T014): activo / snapshot viejo / unknown → `GATE_SKIPPED` / `gate_skipped` — enforce/impl pendiente T040–T045
- [x] CHK043 Decisión/contrato (T014): fuente = `otaEligibility` del edge; backend conserva `receivedAt`. Sin crear `Device.agitatorIntentActive` como escritura; razón `agitator_intent_active` solo lectura
- [x] CHK044 sensorMode bloqueo adicional; nunca gate de movimiento
- [x] CHK045 Update limpia intención; no auto-resume

## Deployment y auditoría

- [x] CHK050 Estados: queued, gate_skipped, downloading, verifying, pending_confirmation, confirmed, timed_out, rolled_back, failed
- [x] CHK051 Tenant isolation, canary, pause/resume, recovery descritos
- [x] CHK052 Audit con updateId/version/device/tenant/reason; sin secretos
- [ ] CHK053 ACL MQTT regresionada con tests (impl)
- [ ] CHK054 Idempotencia deploy/`updateId` con tests (impl)

## Aceptación / tests (impl futura)

- [x] CHK060 Tests manifest/firma/hash/anti-rollback — lab DUT 2026-07-19: válida + inválida + ConfirmedOtaState floor; Phase 3 T031–T034 cerrados en tasks.md
- [ ] CHK061 Tests gates backend y firmware
- [x] CHK062 Tests confirmación / timeout / rollback — `ota-confirm.e2e-spec.ts` (T026) + unit máquina/watchdog; lab B1c PASS_ROLLBACK
- [ ] CHK063 Tests ACL, tenant, idempotencia
- [x] CHK064 tasks.md incluye Gate y “Detenerse si” por tarea de impl

## Decisiones diferidas (parcialmente cerradas en ADR-B1)

- [x] CHK070 Algoritmo de firma elegido y documentado (ECDSA P-256)
- [x] CHK071 Librería de firma elegida (node:crypto + mbedTLS)
- [x] CHK072 Serialización canónica congelada (líneas + artifactRef)
- [x] CHK073 Timeouts (decisión/contrato): confirm remota 15 min; frescura elegibilidad ≤ 90 s (T014); HTTP = inactivity; TTL token aún afinable — no implica gate implementado
- [x] CHK074 Fuente autoritativa idle edge congelada (decisión/contrato T014) — `OTA_ELIGIBILITY_SNAPSHOT_DECISION.md`; enforce pendiente T040–T045
- [x] CHK075 Verify mbedTLS del vector golden en lab — `pio test -e native -f test_ota_manifest_verify` PASS
- [x] CHK076 Prueba controlada rollback en ESP32-S3 no productivo
- [x] CHK076a Protocolo B1c + env lab_ota_health_fail + telemetría slot/estado
- [x] CHK076b Clasificación PASS_ROLLBACK / INCONCLUSIVE_TOOLCHAIN / FAIL_ROLLBACK / ABORT_RECOVERED
- [x] CHK076c `verifyRollbackLater()`=true (OtaArduinoRollbackDefer); lab 2026-07-19 PASS_ROLLBACK

## Criterio 023-A documental

- [x] CHK080 `spec.md` / `plan.md` / `tasks.md` / `checklists/requirements.md` presentes
- [x] CHK081 Revisión humana T003 completada (precisiones raíz/campos/recovery/frescura/boot)
- [ ] CHK082 Autorización explícita para 023-B o primer slice de código
