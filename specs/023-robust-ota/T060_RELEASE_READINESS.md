# T060 — Checklist requirements + release readiness (023-robust-ota)

**Fecha:** 2026-07-19
**HEAD verificado:** `e3de9ca` (T012 cerrado; tramo Phase 4–6 + T012)
**Alcance:** documentación de readiness · **fuera de alcance:** W1/W2 · Secure Boot burn · flota productiva
**PR draft:** [PR_RELEASE_READINESS.md](./PR_RELEASE_READINESS.md)

---

## 0. Veredicto

| Pregunta | Respuesta |
|----------|-----------|
| ¿Checklist `requirements.md` puede pasar a PASS con evidencia de impl/tests? | **SÍ** (ver §8) |
| ¿023 autoriza piloto/producción solo por OTA OK? | **NO** — `T061_LIMITS.md` / `AGENTS.md` |
| ¿W1/W2 autorizados? | **NO** |
| ¿PR a `main` listo sin gates adicionales? | **NO** — ver criterios §6 |
| ¿Migración productiva lista? | **NO** — ver §6.2 |
| ¿Lab W0 canary cerrado? | **SÍ** — PASS (evidencia §4) |

**Resumen:** la feature 023 tiene fases de impl acordadas (T001–T054 + T012 + T060/T061) cerradas con evidencia. Eso **no** equivale a “planta lista” ni a rollout más allá de W0.

---

## 1. Commits requeridos (rama `023-robust-ota`)

Merge-base con `main`: `9ba0f98` (PR #1 histórico). Tramo post-merge relevante hasta HEAD:

| Commit | Rol |
|--------|-----|
| `202b8cf` … `5bd7095` | Políticas elegibilidad / recovery |
| `ddf964b` … `d72897d` | Gate elegibilidad + migración snapshot |
| `d0386ef` … `68b8e1d` | Revalidate edge, HB, sensorless, pump mid-OTA |
| `99afdc5` | Phase 5 policy (T050) |
| `3c01a30` | Control plane + migración canary (T051) |
| `9e0076e` | Dispatcher sealed outbox (T052) |
| `5cb86a8` | Recovery runbook + observabilidad (T053/T054) |
| `41b0e03` … `d1cd288` | T060/T061 release limits + links |
| `e3de9ca` | T012 token ≤ manifest window |

**No incluir en PR:** `.cursor/`, `000fail`, `ota-uploads/`, `manualservo.pdf`, migración ajena no aplicada `20260717000936_add_device_credential/` (si sigue untracked).

---

## 2. Migraciones Prisma requeridas (023 OTA)

Aplicar en orden (`prisma migrate deploy`). Lab local: **up to date** (2026-07-19).

| Migración | Propósito |
|-----------|-----------|
| `20260719103000_ota_deploy_status_023` | Estados normativos deploy |
| `20260719114500_ota_pending_confirmation_at` | Watchdog confirm remota |
| `20260719200000_device_ota_eligibility_snapshot` | Snapshot idle/active/unknown |
| `20260719220000_ota_rollout_canary` | `OtaRollout` / membership + unique RUNNING/tenant |
| `20260719223000_ota_rollout_dispatch_outbox` | Outbox sealed + bridge stamp |

**Prerrequisitos históricos OTA** (si entorno limpio): `20260328100000_add_ota_deployments` (+ cadena previa del repo).

**Rollback de esquema:** solo forward-fix; no hay down scripts. Rollback operativo = pause/cancel + imagen superior (§6.3), no `migrate down`.

---

## 3. Contratos OTA, auditoría y runbooks

| Artefacto | Estado |
|-----------|--------|
| `spec.md` / `plan.md` / `ADR-B1-…` | Presentes |
| `OTA_ELIGIBILITY_SNAPSHOT_DECISION.md` | Congelado (T014) |
| `OTA_RECOVERY_VERSION_POLICY.md` | Congelado (T015) — sin downgrade remoto |
| `OTA_POST_UPDATE_NO_AUTO_RESUME_CONTRACT.md` | Congelado (T045) |
| `PHASE5_ROLLOUT_RECOVERY_DECISION.md` | Aprobado (T050) |
| `T051_ROLLOUT_PRECHECK.md` / `T052_DISPATCHER_DESIGN.md` | Cerrados |
| `T053_RECOVERY_RUNBOOK.md` | Presente (pause/resume, BLOCKED, bridge) |
| Audit control plane | `ota-rollout-audit.ts` + tests; metadata sin secretos |
| Audit deploy/dispatch | logs con `updateId`/`deviceId`; sealed payload no en HTTP/audit |

**Residual documental:** Timeouts T012 **cerrados** (`OTA_TIMEOUTS_T012.md`). Pendiente ops: **W1/W2** + HIL/producción (T061).

---

## 4. Evidencia W0 y pendientes W1/W2

| Ítem | Evidencia |
|------|-----------|
| Bitácora | `lab-runs/2026-07-19-t052-w0-bitacora.md` |
| Snapshot | `lab-runs/2026-07-19-t052-w0-evidence.json` |
| Outcome | PASS · `updateId` único · CONFIRMED · device ONLINE 1.0.7 · outbox PUBLISHED · bridge aplicado |
| Flag al cierre | `OTA_ROLLOUT_DISPATCH_ENABLED` off · backend sesión detenido |
| W1 / W2 | **Pendientes / prohibidos** hasta OK humano + potencia/aislamiento + plan cohorte |

Otros labs de soporte (no sustituyen W0 canary): B1c rollback, signed OTA bitácoras en `lab-runs/`.

---

## 5. Secretos y configuración de producción

| Variable | Lab | Production |
|----------|-----|------------|
| `SECRETS_AT_REST_KEY` | Opcional → HKDF(`JWT_SECRET`) | **Obligatoria** (Joi + `resolveSecretsAtRestKey`); hex≥32 / material 32 bytes |
| `OTA_ROLLOUT_DISPATCH_ENABLED` | Default **false**; on solo ventana lab | Debe permanecer **false** hasta procedimiento canary autorizado |
| `JWT_SECRET` | Requerido | Requerido; **no** sustituye at-rest en prod |
| `OTA_MANIFEST_PRIVATE_KEY_*` | Lab keys aisladas | Material prod dedicado; rotación planificada |
| `OTA_DOWNLOAD_HOST_ALLOWLIST` | localhost | Hosts HTTPS allowlist reales |
| `OTA_BASE_URL` / TLS | Lab | HTTPS obligatorio en prod paths |

Evidencia de enforce: `env.schema.ts`, `sealed-secret.ts`, `env-secrets-at-rest.spec.ts`, `sealed-secret.spec.ts`.
`.env.example` documenta generación: `openssl rand -hex 32`.

**Prohibido en logs/audit/HTTP:** blob sealed, URL con token, PEM privadas, passwords.

---

## 6. Criterios explícitos de salida

### 6.1 Abrir / mergear PR (rama → `main`)

**MUST antes de merge:**

1. Diff limitado a paths 023 (sin `ota-uploads/`, PDFs, `.cursor/`, migraciones ajenas).
2. CI verde: unit OTA relevantes + `mosquitto-acl` / tenant ACL smoke + e2e confirm si aplica en pipeline.
3. `npx prisma validate` + migraciones listadas en §2 presentes en el PR.
4. Checklist `requirements.md` en PASS (este T060).
5. Nota explícita en descripción PR: **no autoriza W1/W2 ni piloto productivo**.
6. T061 merged o incluido en el mismo PR (recomendado): “023 ≠ planta lista”.

**MUST NOT en el PR:** activar `OTA_ROLLOUT_DISPATCH_ENABLED=true` por defecto; incluir `SECRETS_AT_REST_KEY` real.

### 6.2 Migración productiva (DB)

**MUST:**

1. Backup / snapshot DB previo.
2. `migrate deploy` en ventana de mantenimiento; verificar unique parcial `ota_rollouts_one_running_per_tenant`.
3. Setear `SECRETS_AT_REST_KEY` **antes** del primer deploy/trigger sellado en prod.
4. Confirmar `OTA_ROLLOUT_DISPATCH_ENABLED=false` en secrets del entorno.
5. Smoke: create rollout DRAFT **sin** dispatch; ACL MQTT intacta.

**MUST NOT:** `migrate reset` en prod; SQL manual para “arreglar” memberships como path primario.

### 6.3 Rollback operativo (post-deploy código/DB)

1. Mantener / forzar `OTA_ROLLOUT_DISPATCH_ENABLED=false`.
2. `pause` o `cancel` rollouts `RUNNING`; si `BLOCKED` → runbook T053 §3 (evidencia humana → unblock).
3. Redeploy solo con `versionInt` **estrictamente mayor** al floor (`OTA_RECOVERY_VERSION_POLICY` / T015).
4. Factory USB/UART solo T015; **sin** downgrade remoto ni borrar floor.
5. Esquema Prisma: no revertir migraciones; compensar en ops.

---

## 7. Evidencia de tests (mapeo checklist)

| CHK | Evidencia |
|-----|-----------|
| CHK053 ACL MQTT | `mosquitto-acl.spec.ts`; `mqtt-tenant-acl.spec.ts`; device solo su namespace |
| CHK054 Idempotencia `updateId` | `ota-claim-pause.spec.ts`; dispatcher replay; W0 `uniqueUpdateIdCount=1` |
| CHK061 Gates BE/FW | `ota-eligibility-gate.spec.ts`; `test_ota_local_revalidate`; T041–T044 |
| CHK062 Confirm/timeout/rollback | `ota-confirm.e2e-spec.ts`; B1c PASS_ROLLBACK |
| CHK063 ACL/tenant/idempotencia | `ota-deploy-tenant.spec.ts` + CHK053/054 |
| CHK060 Manifest | T031–T034 + lab signed OTA |
| Regresión 021 | `ota-t054-021-regression.spec.ts` |

---

## 8. Actualización checklist

Tras este artefacto, `checklists/requirements.md` marca ítems de impl pendientes (CHK053/054/061/063/082) como **satisfechos con evidencia**, y aclara que el PASS del checklist = **cierre de requisitos 023**, no autorización de producción.

---

## 9. Siguiente

- Abrir PR solo con banner NO-GO: `PR_RELEASE_READINESS.md` (push pendiente de autorización).
- W1/W2: solo con OK humano + más devices piloto + flag controlado + aislamiento de potencia.
