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

- [x] CHK020 Campos firmados obligatorios: schemaVersion, keyId, target, channel, version, versionInt, updateId, deviceId, sizeBytes, sha256, issuedAt, expiresAt (+ signature aparte)
- [x] CHK021 Firma cubre campos vía serialización canónica (formato exacto TBD 023-B); URL/token no puede mutar artefacto/target/binding sin invalidar firma/hash
- [x] CHK022 Raíz inmutable/protegida; NVS solo keyset secundario verificado por raíz (no equivalente a raíz)
- [x] CHK023 Algoritmo/librería **no** inventados; diferidos a 023-B
- [x] CHK024 Recovery downgrade prohibido en 023-A (TBD 023-B)
## Anti-rollback y boot

- [x] CHK030 Rechazo de versionInt no estrictamente superior (también recovery en 023-A)
- [x] CHK031 OTA partition + rollback real exigidos
- [x] CHK032 Healthcheck local antes de markBootValid; MUST NOT depender de MQTT/Wi‑Fi
- [x] CHK033 Desconocido/fallo local → no markBootValid
- [x] CHK035 Confirmación remota posterior/separada; `timed_out` = remoto no confirmado ≠ rollback garantizado
- [ ] CHK034 Timeouts numéricos de confirmación remota / frescura fijados (023-B)
## Gates operativos

- [x] CHK040 Backend solo solicita si idle + fresco según `receivedAt` server-side (no hora ESP32)
- [x] CHK041 Edge revalida estado local idle/active/unknown antes de flash
- [x] CHK042 Activo/viejo(desconocido fresco)/desconocido → GATE_SKIPPED / gate_skipped
- [x] CHK043 No crear `Device.agitatorIntentActive` en 023-A; fuente snapshot TBD
- [x] CHK044 sensorMode bloqueo adicional; nunca gate de movimiento
- [x] CHK045 Update limpia intención; no auto-resume

## Deployment y auditoría

- [x] CHK050 Estados: queued, gate_skipped, downloading, verifying, pending_confirmation, confirmed, timed_out, rolled_back, failed
- [x] CHK051 Tenant isolation, canary, pause/resume, recovery descritos
- [x] CHK052 Audit con updateId/version/device/tenant/reason; sin secretos
- [ ] CHK053 ACL MQTT regresionada con tests (impl)
- [ ] CHK054 Idempotencia deploy/`updateId` con tests (impl)

## Aceptación / tests (impl futura)

- [ ] CHK060 Tests manifest/firma/hash/anti-rollback
- [ ] CHK061 Tests gates backend y firmware
- [ ] CHK062 Tests confirmación / timeout / rollback
- [ ] CHK063 Tests ACL, tenant, idempotencia
- [x] CHK064 tasks.md incluye Gate y “Detenerse si” por tarea de impl

## Decisiones diferidas (no marcar como hechas)

- [ ] CHK070 Algoritmo de firma elegido y documentado
- [ ] CHK071 Librería de firma elegida
- [ ] CHK072 Serialización canónica congelada
- [ ] CHK073 Timeouts (frescura, confirmación, token) congelados
- [ ] CHK074 Fuente autoritativa idle edge congelada

## Criterio 023-A documental

- [x] CHK080 `spec.md` / `plan.md` / `tasks.md` / `checklists/requirements.md` presentes
- [x] CHK081 Revisión humana T003 completada (precisiones raíz/campos/recovery/frescura/boot)
- [ ] CHK082 Autorización explícita para 023-B o primer slice de código
