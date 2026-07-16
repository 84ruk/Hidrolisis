# PLAN 020-F4 — Credential lifecycle (spec `5db0f65`+)

Fuente normativa: `specs/020-f4-credential-lifecycle/spec.md`

**Estado del plan:** C1–C7 implementados; C8 docs en curso/entrega.
**Status feature:** IMPLEMENTATION_COMPLETE — VALIDATION_PENDING
**No DONE. No deploy-ready. Sin apply EMQX cloud.**

### Evidencia (local)

| Entrega | Evidencia |
|---------|-----------|
| C1–C3 / C3C | Schema + lifecycle Nest + `/mqtt/auth` grace + hard-rotate público 410 |
| C4–C5 / C5.1 | Native policy + NVS-A + build `dev` |
| C6 | E2E mock MQTT + `/mqtt/auth` real (Postgres test) |
| C7 | `b698181` — retire F4-B; native + `run -e dev` PASS (C7.1) |
| C8 | Contrato + runbook (este slice; documentación only) |

Pendiente validación externa: authenticator HTTP EMQX lab; smoke placa TLS.

Sin ejecutar infraestructura cloud en esta fase docs.

---

## Decisiones congeladas

| Tema | Norma |
|------|--------|
| Autoridad | HTTP Nest; no built-in sync en happy-path |
| Proof clocks | `pendingAuthAt` / `connectedAt` / `proofHeartbeatAt` = recepción Nest |
| connected | Solo avanza si ya existe `pendingAuthAt` |
| heartbeat | Solo prueba si recepción Nest > `connectedAt` |
| Gracia pending | cutover \| proof \| **pending_finalize** |
| Finalize | Ambos hashes hasta `finalized`; retries; `failed_needs_operator` conserva ambos |
| Firmware timeout→old | Solo si **no** recibió `finalize` |
| NVS-A | `mqtt_pend` separado; durable promote **antes** de publicar `finalized` |
| Flag | Default false; bloquea **nuevas**; no rompe no-terminales; disable con activos → reject/drain |
| E2E gracia | Mock MQTT + `/mqtt/auth` real, o EMQX **local** HTTP; nunca passwd Mosquitto para dual-hash; nunca EMQX prod |
| Mosquitto | ACL/topics / smoke sin gracia real |

---

## Orden de commits

| # | Commit | Entrega |
|---|--------|---------|
| **C1** | `feat(db): DeviceCredentialRotation + pending_finalize` | Schema, enum snake_case, unique parcial |
| **C2** | `test(backend): lifecycle state + auth grace` | Unit rojo→verde con C3 |
| **C3** | `feat(backend): lifecycle + mqtt protocol + restrict hard-rotate HTTP` | Servicio, auth, topics, **restringir/eliminar** `POST …/credentials/rotate` público |
| **C4** | `test(firmware): pending namespace + finalize native` | Tests native |
| **C5** | `feat(firmware): NVS-A lifecycle handlers` | Durable promote → luego `finalized` |
| **C6** | `test(e2e): lifecycle with mock MQTT + /mqtt/auth` | Postgres test; no dual-hash vía passwd |
| **C7** | `refactor: retire F4-B skeleton` | Solo tras C5/C6 + firmware compatible |
| **C8** | `docs: contract + EMQX HTTP runbook` | Sin apply cloud |

Provision interno sigue llamando hard rotate privado desde C3+.

---

## C1 — DB

- Enum incl. `pending_finalize` (snake_case SQL=Prisma).
- FK `deviceId` → `Device.id`.
- Unique parcial no-terminales (5 estados pending).
- Columnas clock: `pendingAuthAt`, `connectedAt`, `proofHeartbeatAt` (Nest).

Archivos: `schema.prisma`, `migrations/.../migration.sql`.

---

## C2 — Tests backend

- Proof: auth sola / HB sola / connected sin `pendingAuthAt` → no avanza.
- HB recepción ≤ `connectedAt` → no completa (sesión vieja).
- No usar timestamp de payload device.
- `pending_finalize`, dup finalize/finalized, crash finalize.
- Dos starts concurrentes → unique parcial.
- Flag false: no start; auth+recovery con no-terminal sí.
- Disable con activos rechazado/drain.
- Retry sin plaintext.

Archivos: `test/unit/credential-lifecycle.service.spec.ts`,
`test/unit/mqtt-auth-lifecycle.spec.ts`.

---

## C3 — Backend / auth / protocol + hard-rotate HTTP

### Servicio
State machine §7; start solo si flag true; drain si flag false + no-terminal.

### `/mqtt/auth`
Current; pending en cutover|proof|finalize **aunque flag false** si hay
no-terminal.

### MQTT
prepare/saved/commit/connected/finalize/finalized/abort; retain=false;
secret solo prepare.

### Proof
Set clocks en handlers Nest al recibir auth/connected/heartbeat.

### Hard rotate público
En **este commit**: restringir o eliminar `POST …/credentials/rotate` que
devuelve secret; hard rotate queda privado a `ProvisionService` / recovery
offline documentada.

### Boot recovery
- Sin no-terminales + flag off → no mutar.
- Con no-terminales → reanudar finalize/commit cuando MQTT listo (aunque flag
  off).
- No abort masivo automático que rompa gracia.

Archivos: `credential-lifecycle/**`, `mqtt-auth.controller.ts`,
`mqtt.service.ts`, `mqtt.types.ts`, `devices.controller.ts` (HTTP rotate),
`env.schema.ts`, `app.config.ts`, `mosquitto/acl.conf` (topics).

**No** retirar aún F4-B handover (C7).

---

## C4 — Tests firmware

Native: pending namespace; durable-before-finalized; timeout→old; power-loss;
retry finalize idempotente.

---

## C5 — Firmware NVS-A

- `mqtt_pend` + s0/s1 current.
- Handlers prepare→…→finalize.
- **Orden finalize:** (1) promoción active NVS durable (2) publish `finalized`.
  Corte entre 1 y 2: retry finalize re-promueve de forma segura.
- Timeout local → old solo sin haber recibido finalize.

Archivos: `MqttCredentials.*`, `MqttManager.*`, `topics.h`, `main.cpp`.

---

## C6 — E2E

- Postgres `localhost:5434`.
- **Mock** publisher/subscriber MQTT in-process **+** HTTP real a `/mqtt/auth`
  (dual-hash), **o** EMQX local con HTTP auth.
- **Prohibido:** usar Mosquitto passwd como prueba de gracia dual-hash.
- Mosquitto opcional solo ACL/smoke sin gracia.
- Casos: HB viejo; dup/pérdida finalize; crash pending_finalize; concurrent
  start; flag off drain; recovery sin plaintext; never EMQX prod.

Archivo: `test/e2e/credential-lifecycle.e2e-spec.ts`.

Comandos futuros:
```bash
cd backend && npm run test:db:up && npm run test:db:migrate
npm test -- --testPathPattern='credential-lifecycle|mqtt-auth-lifecycle'
npm run test:e2e -- --testPathPattern=credential-lifecycle
cd firmware && uvx --from platformio platformio test -e native -f test_credential_lifecycle
```

---

## C7 — Retirar F4-B

**Hecho** @ `b698181` tras C5+C6 + compat firmware (C7.1 native+dev PASS):

- Eliminado `rotateCredentialsWithHandover`, `POST …/rotate-credentials`,
  topics legacy `credentials`/`ack`.
- Hard-rotate HTTP público permanece 410 (C3C).
- Orden despliegue futuro: firmware F4 → backend C7 (no desplegado aún).

---

## C8 — Docs

**Entrega:**

- `backend/docs/CREDENTIAL_LIFECYCLE_CONTRACT.txt`
- `backend/docs/EMQX_HTTP_AUTH_RUNBOOK.txt`
- Actualización de status/evidencia en `spec.md` / este `plan.md`

Contrato + runbook EMQX HTTP (precondiciones enable prod).
**Documentación solamente — no apply cloud.**
Status honesto: IMPLEMENTATION_COMPLETE — VALIDATION_PENDING.

---

## Riesgos / rollback

| Riesgo | Mitigación |
|--------|------------|
| Clock device mentiroso | Solo clocks Nest |
| Flag off mid-flight | Drain; auth gracia sigue |
| Promote BD prematuro | Solo tras `finalized` |
| E2E falso positivo passwd | Mock + `/mqtt/auth` |
| F4-B vs firmware nuevo | C7 después de C5/C6 |

Rollback: flag false (drain activos); provision hard rotate interno intacto;
migration forward-only salvo orden humana.

---

## Criterio de salida

C1–C8 entregados con status IMPLEMENTATION_COMPLETE — VALIDATION_PENDING.
No push/deploy/enable prod sin orden humana + validación EMQX lab + smoke placa.
