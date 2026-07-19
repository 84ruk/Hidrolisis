# Implementation Plan: 023-robust-ota

**Branch**: `023-robust-ota`
**Date**: 2026-07-18
**Spec**: [spec.md](./spec.md) — `SPEC_DRAFT — 023-A`
**Checklist**: [checklists/requirements.md](./checklists/requirements.md)
**Tasks**: [tasks.md](./tasks.md)

**Estado del plan**: impl de fases acordadas cerrada en lab (ver `tasks.md` T060). **NO-GO** producción / W1+ — `T061_LIMITS.md` / `AGENTS.md`. Este plan **no** autoriza flota, Secure Boot burn, ni cambios a 021/026/Modbus/B-06.

---

## Summary

Endurecer el OTA ESP32 existente (F6-A) hacia un flujo con **manifest firmado**, **anti-rollback**, **boot-confirmation** tras healthcheck, **gates idle/fresco**, máquina de estados auditable y rollout/recuperación — en slices pequeños, **sin** mezclar movimiento, Modbus, B-06, 021 ni provisioning general.

```text
023-A  Spec Kit (este plan) — docs only
023-B  Decisiones técnicas (firma, canonicidad, timeouts, clave)
023-C  Confirmación + rollback real + estados backend
023-D  Manifest firmado end-to-end
023-E  Gates idle/fresco + sensorMode block adicional
023-F  Canary / pause / recovery + tenant harden
```

Orden de implementación **sugerido** (ajustable tras 023-B): C → D → E → F, o D temprano si la firma bloquea el resto.

---

## Technical Context

| Campo | Valor |
|-------|--------|
| Language / stack | NestJS backend, PlatformIO/Arduino ESP32-S3 firmware |
| Baseline | F6-A: MQTT trigger + HTTPS token download + SHA-256 streaming |
| Storage | Postgres/`FirmwareRelease`/`OtaDeployment` (evolución de estados); filesystem de binarios |
| Testing | Jest unit/e2e backend; PlatformIO native/host para verify; ACL regression |
| Constraints | TLS + firma; no secretos en audit; no auto-resume agitación post-OTA |
| Unknowns (023-B) | Algoritmo/librería firma; serialización canónica; timeouts; anclaje clave; fuente “idle” |

## Constitution / AGENTS.md check

| Principio | Resultado |
|-----------|-----------|
| Seguridad e integridad > velocidad | PASS — gates fail-closed, firma+TLS |
| Spec Kit numerado + slices | PASS — 023-A…F |
| No mezclar OTA con otras features | PASS — non-goals explícitos |
| No secretos en logs/audit | PASS — FR-007 |
| No confiar tenant desde device | PASS — server-side |

---

## Current baseline (inventory pointers)

| Área | Path / nota |
|------|-------------|
| Firmware OTA | `firmware/src/ota/OtaManager.{h,cpp}` |
| MQTT topics | `firmware/src/mqtt/topics.h`; `backend` mqtt types |
| Backend OTA | `backend/src/ota/*` |
| Prisma | `FirmwareRelease`, `OtaDeployment`, `OtaDeployStatus` |
| Particiones | PlatformIO `min_spiffs.csv` (framework); dual OTA |
| Secure Boot plan | `firmware/SECURITY_HARDWARE_PLAN.md` — **fuera** de 023 |

**Brechas conocidas:** sin firma de manifest; sin `success`/confirmación; rollback bootloader dudoso; `markBootValid` prematuro; gates operativos ausentes; tenant deploy débil; tests OTA escasos.

---

## Design pillars (normative pointers → spec)

1. **Manifest firmado** — campos obligatorios §6 (incl. `updateId`/`deviceId`/`issuedAt`/`expiresAt`); URL/token = TBD 023-B sin mutar artefacto/binding sin invalidar firma/hash; raíz inmutable (NVS ≠ raíz).
2. **Integridad** — SHA-256 artefacto + TLS; firma autentica metadatos.
3. **Anti-rollback / boot** — `versionInt` siempre estrictamente superior en 023-A (recovery downgrade TBD 023-B, no permitido ahora); healthcheck local sin MQTT/Wi‑Fi; confirmación remota separada; `timed_out` = remoto no confirmado.
4. **Gates** — backend idle+fresco vía `receivedAt` server-side; edge solo idle/active/unknown local; else `GATE_SKIPPED` / `gate_skipped`.
5. **Estados** — `queued`, `gate_skipped`, `downloading`, `verifying`, `pending_confirmation`, `confirmed`, `timed_out`, `rolled_back`, `failed`.
6. **Ops** — tenant, canary, pause/resume, recovery, audit sin secretos.
7. **Post-update** — limpiar intención agitación; no auto-resume.

### Fuente “idle” (TBD)

No introducir `Device.agitatorIntentActive` en 023-A. La fuente autoritativa del snapshot edge se decide en investigación 023-B/E (telemetría/heartbeat/contrato edge) **sin** arrastrar Modbus ni B-06 a este feature.

`sensorMode` puede bloquear OTA adicionalmente; **nunca** es gate de movimiento.

---

## Project structure (docs this feature)

```text
specs/023-robust-ota/
├── spec.md
├── plan.md              # este archivo
├── tasks.md
└── checklists/
    └── requirements.md
```

### Source paths previstos (implementación futura — no tocar en 023-A)

```text
backend/src/ota/
backend/prisma/schema.prisma          # solo en slices de impl autorizados
firmware/src/ota/
firmware/platformio.ini               # sdkconfig rollback real
mosquitto/acl.conf                    # solo si status/topics nuevos lo exigen
backend/test/unit|e2e/…ota…
firmware/test/…                       # vectores firma/hash
```

**Prohibido en 023:** editar specs/código de 026, 021, provisioning general, o quemar eFuses/Secure Boot como parte de este plan.

---

## Phases

### Phase 0 — 023-A (actual)

- Congelar amenaza, campos de manifest, estados, gates conceptuales, non-goals.
- **Detenerse si:** se pide implementar código sin OK de spec.

### Phase 1 — 023-B (decisiones técnicas)

- Elegir algoritmo/librería de firma y formato canónico (campos firmados ya fijados en spec §6).
- Fijar timeouts (frescura por `receivedAt` backend, confirmación **remota**, token TTL).
- Anclaje **inmutable** de raíz; NVS solo keyset secundario verificado; rotación.
- Delivery URL/token sin permitir mutar artefacto/target/binding sin invalidar firma/hash.
- Recovery downgrade policy (hoy prohibida).
- Fuente snapshot idle.
- **Detenerse si:** se inventan valores “definitivos” sin evidencia/review; o se trata `timed_out` como rollback garantizado; o healthcheck exige MQTT/Wi‑Fi.

### Phase 2 — Confirmación + rollback (impl)

- Habilitar rollback bootloader real; healthcheck **local** (independiente de red); estados `pending_confirmation` / `confirmed` / `timed_out` / `rolled_back`.
- Tests de máquina de estados; distinguir `timed_out` remoto vs `rolled_back` local.
- **Detenerse si:** se afirma SUCCESS/`confirmed` sin confirmación; o se hace rollback por sola pérdida de MQTT/Wi‑Fi.

### Phase 3 — Manifest firmado (impl)

- Generación/verificación; rechazo fail-closed; tests vectores.
- **Detenerse si:** se omite TLS o se trata la firma como suficiente sin hash de binario.

### Phase 4 — Gates (impl)

- Backend + edge; `gate_skipped`; sensorMode adicional.
- **Detenerse si:** se usa sensorMode como proxy de movimiento o se mezcla Modbus.

### Phase 5 — Rollout + audit + recovery

- Canary, pause/resume, tenant harden, audit fields, runbook recovery.
- **Detenerse si:** audit registra tokens/secretos.

---

## Testing strategy (aceptación)

| Área | Qué probar |
|------|------------|
| Manifest / firma / hash | Vectores válidos/inválidos; alteración de campo |
| Anti-rollback | versionInt ≤ confirmada rechazada |
| Gates | Backend y firmware; idle fresco vs activo/viejo/desconocido |
| Confirmación | healthcheck local sin red; confirm remota; timeout ≠ rollback; no markBootValid en fallo local |
| ACL / tenant / idempotencia | Cross-tenant deny; ACL topics; redeploy seguro |
| Regresión | 021 intacto; no cambios Modbus/B-06 en diffs de 023 |

Timeouts/algoritmos concretos en tests: **placeholders hasta 023-B**.

---

## Risks

| Riesgo | Mitigación |
|--------|------------|
| Mezcla accidental con 026 | Non-goals + review de diff; gate “detenerse si” en tasks |
| Rollback “falso” (-D sin sdkconfig) | Task explícita de habilitación real + test |
| Stuck `pending_confirmation` | Watchdog + recovery |
| Clave OTA comprometida | Rotación con cadena; runbook revoke `keyId` |
| Falsa sensación de seguridad sin Secure Boot | Documentar dependencia externa; no afirmar autenticidad de boot ROM |

---

## Checkpoint

023-A completo cuando humano revisa spec/plan/tasks/checklist y autoriza 023-B o un slice de implementación concreto. **Sin eso: no código productivo.**
