# Spec 020-F4 — MQTT credential lifecycle (HTTP auth Nest)

**Status:** IMPLEMENTATION_COMPLETE — VALIDATION_PENDING
**Not DONE. Not deploy-ready.**
**Branch:** `feature/020-f4-credential-lifecycle`
**Implementation tip (docs slice C8):** post-`b698181` (C7 retire F4-B)
**Base tip histórico:** `feature/020-f3a-provisioning-claim-hardening` @ `5cad373`
**Predecessor:** 020-F3A (DONE) — claim hardening; provisioning still uses hard
`rotateCredentials` privado for first secret delivery over HTTPS
**Docs:** `backend/docs/CREDENTIAL_LIFECYCLE_CONTRACT.txt`,
`backend/docs/EMQX_HTTP_AUTH_RUNBOOK.txt` (documentación solamente; sin apply cloud)

### Evidencia de implementación (honesta)

| Capa | Resultado |
|------|-----------|
| Units lifecycle / mqtt auth grace / provision | PASS (local) |
| E2E local mock MQTT + `/mqtt/auth` real (Postgres test) | PASS |
| Native `test_credential_lifecycle` + `test_mqtt_cred_slots` | PASS |
| Firmware `platformio run -e dev` | PASS |
| Authenticator HTTP EMQX lab/local | **PENDIENTE** |
| Smoke placa con MQTT TLS | **PENDIENTE** |

Enable prod del flag: solo tras validación externa del runbook EMQX + smoke placa.
Flag default permanece **false**.

---

## 1. Problem statement

El código base previo a F4 contenía un esqueleto de handover
(`rotateCredentialsWithHandover`, retirado en **C7**) que publicaba el password
en claro por MQTT, esperaba un ACK `saved`, invalidaba el slot NVS antiguo al
guardar, y luego reemplazaba la única password en EMQX built-in / Mosquitto
passwd. Eso dejaba una ventana de brick (NVS=new, broker=old), no soportaba
gracia real, no persistía `rotationId`/estado, y mezclaba autoridad entre
EMQX built-in y el hash en BD.

F4 redefine el lifecycle sobre **una sola autoridad de validación en
producción**: EMQX HTTP authenticator → Nest `POST /mqtt/auth` → hashes en BD.
La gracia acepta **hash actual + hash pending** solo en estados de cutover,
proof y finalize. El protocolo (prepare / saved / commit / connected /
finalize / finalized / abort) es **específico** y **no** autoriza command
ACK/QoS general.

---

## 2. Goals

1. Autoridad única de password en producción: HTTP auth Nest.
2. Gracia inequívoca: pending aceptado solo en
   `pending_broker_cutover` | `pending_proof` | `pending_finalize`.
3. Proof triple con relojes **solo del backend** (recepción):
   pending auth → `connected` (si ya hay `pendingAuthAt`) → heartbeat recibido
   después de `connectedAt`. Ninguna transición crítica usa timestamp del
   payload del device.
4. Finalización segura: ambos hashes hasta `finalized`; retries idempotentes;
   `failed_needs_operator` conserva ambos; firmware durable antes de
   `finalized`.
5. Unique parcial de no-terminales; NVS opción A.
6. Flag: default false; no inicia nuevas rotaciones si off; no rompe rotaciones
   en progreso; enable prod solo con HTTP EMQX validado externamente.
7. E2E con mock MQTT + `/mqtt/auth` real (o EMQX local HTTP); nunca Mosquitto
   passwd para dual-hash; nunca EMQX productivo.

---

## 3. Non-goals (fuera de alcance)

| Área | Motivo |
|------|--------|
| OTA / particiones / firmas firmware | Feature OTA dedicada |
| Frontend / UX de rotación | Slice posterior |
| Staging flags genéricos | Operaciones, no F4 |
| ACL/QoS/ACK **general** de comandos | Protocolo de credenciales independiente |
| Implementar TLS / certs / mTLS en este slice | Precondición operacional |
| Secure Boot / Flash Encryption | Hardware security dedicada |
| Perfiles de proceso / Bacillus | Dominio de proceso |
| Configurar authenticator HTTP de EMQX en cloud | Runbook documentado; no ejecutado |
| EMQX built-in como validador de lifecycle | Excluido de producción F4 |
| Cambiar claim F3A / SoftAP provisioning | First-secret por HTTPS `/provision` |
| Rotar username, host, port o CA en F4 | Transporte/config fuera de alcance |
| Probar gracia con Mosquitto passwd | Un solo password; no dual-hash |

---

## 4. Autoridad única (congelado)

### 4.1 Producción

```
ESP32 MQTT CONNECT
  → EMQX HTTP Authenticator
  → Nest POST /mqtt/auth
  → Prisma: Device + DeviceCredentialRotation (si aplica gracia)
  → allow | deny
```

- EMQX built-in **NO** valida passwords del lifecycle F4. No
  `EmqxApiService.syncDeviceUser` en happy-path F4.
- `EmqxApiService` puede kick/delete en revoke/tenant; no es fuente de verdad
  del password.
- Mosquitto solo local/dev/test; nunca production-ready. Puede usarse para
  ACL/topics y smoke **sin** gracia real (passwd de un solo secret).

### 4.2 Feature flag (congelado)

`CREDENTIAL_LIFECYCLE_ENABLED` default **`false`**.

| Situación | Comportamiento |
|-----------|----------------|
| Flag **false**, sin rotación no-terminal | No iniciar lifecycle; endpoints start fail-closed |
| Flag **false**, existe ≥1 rotación no-terminal | `/mqtt/auth` **sigue** aceptando actual+pending según status; recovery **sigue** procesando commit/finalize/finalized de esa rotación. **Nunca** romper progreso |
| Intento de disable efectivo con rotaciones activas | La app **rechaza o desplaza** el disable (config/API no aplica off, o queda “drain” hasta terminales); no cortar gracia mid-flight |
| Producción: enable inicial | Solo tras precondiciones HTTP auth EMQX **documentadas y validadas externamente** (runbook); no enable ciego |

Boot recovery: si flag off **y** no hay no-terminales, no mutar filas. Si hay
no-terminales, recovery de esas filas **sí** corre (aunque flag off) cuando MQTT
esté listo — para no dejar orphan brick. No abort masivo de pre-saved solo por
“flag off al arrancar” si eso deja device inconsistente; preferir drain.

Lab/test puede enable con mock MQTT + `/mqtt/auth` o EMQX local HTTP.

### 4.3 Implicación

Cutover = qué hashes acepta Nest. El broker no rota password built-in en F4.

---

## 5. Gracia inequívoca (congelado)

| Capa | Comportamiento |
|------|----------------|
| Nest current | `Device.deviceSecret` válido hasta el instante de `completed` (tras `finalized`) |
| Nest pending | `pendingSecretHash` **SOLO** si status ∈ {`pending_broker_cutover`, `pending_proof`, `pending_finalize`} |
| `pending_delivery` / `pending_device_save` | **Nunca** aceptan pending |
| Durante `pending_finalize` | **Ambos** hashes siguen válidos |
| EMQX built-in | No dos passwords por `user_id` |
| Firmware NVS | Activo = old; namespace **pending separado** (opción A). Old no se invalida en prepare/saved/commit/connected |
| Tras `finalize` device | Promote durable en NVS activo **primero**; luego `finalized`. Si corte antes de durable, retry finalize es seguro |
| Tras `finalized` + BD `completed` | Solo hash nuevo en `Device.deviceSecret`; pending limpiado |

---

## 6. Protocolo MQTT de credenciales (congelado)

QoS 1, **retain=false** en todos los mensajes de credenciales.

| Dirección | Topic | Mensaje | Semántica |
|-----------|-------|---------|-----------|
| Backend → device | `reactor/{deviceId}/credentials/prepare` | `{ rotationId, password }` | Única entrega plaintext. Sin username/host/port/CA |
| Device → backend | `reactor/{deviceId}/credentials/saved` | `{ rotationId, status: "saved"\|"error", … }` | NVS pending escrito; no prueba conectividad |
| Backend → device | `reactor/{deviceId}/credentials/commit` | `{ rotationId }` | Usar pending en próxima conexión |
| Device → backend | `reactor/{deviceId}/credentials/connected` | `{ rotationId }` | Obligatoriedad de recepción; **sin** timestamp confiable del device |
| Backend → device | `reactor/{deviceId}/credentials/finalize` | `{ rotationId }` | Tras proof triple; ordena promover pending |
| Device → backend | `reactor/{deviceId}/credentials/finalized` | `{ rotationId }` | Tras promote **durable**; habilita completed en BD |
| Backend → device | `reactor/{deviceId}/credentials/abort` | `{ rotationId, reason? }` | Descarta pending; conserva/restaura old (fases pre-finalize) |

### 6.1 Flujo obligatorio (happy path)

```
saved
  → pending_broker_cutover
  → commit
  → pending_proof
  → [pendingAuthAt set AND connected received AND backend heartbeat after connectedAt]
  → pending_finalize + publish finalize
  → finalized(rotationId)
  → promote pendingSecretHash → Device.deviceSecret, limpiar pending, completed
```

### 6.2 Transporte inmutable

username (= deviceId), host, port y CA **congelados** en F4.

### 6.3 Reglas de secreto

- Password solo en `prepare` (y `/provision` HTTPS first secret).
- Prohibido en logs, audit, retained, BD reversible, HTTP status/retry.
- Mensajes distintos de `prepare` nunca incluyen password.

### 6.4 Proof triple — relojes solo del backend (normative)

`pendingAuthAt`, `connectedAt` y `proofHeartbeatAt` son timestamps de
**recepción/procesamiento en Nest**, nunca campos confiados del payload
firmware. Ninguna transición crítica usa timestamp enviado por el dispositivo.

Orden causal obligatorio:

1. `/mqtt/auth` verifica `pendingSecretHash` → Nest setea `pendingAuthAt`
   (clock servidor) si estaba vacío.
2. Mensaje `connected(rotationId)`: **solo avanza** si `pendingAuthAt` ya
   existe; entonces Nest setea `connectedAt` = ahora (servidor).
3. Heartbeat MQTT: **solo prueba** si Nest lo recibe **después** de
   `connectedAt` (comparar clock de recepción servidor); entonces
   `proofHeartbeatAt` / `proofAt`.

**Nunca** completar con:

- auth o heartbeat aislados;
- heartbeat de sesión vieja (recepción antes de `connectedAt`);
- `connected` sin `pendingAuthAt` previo.

### 6.5 Finalización segura

- Proof triple → `pending_finalize` + publish `finalize` (ambos hashes válidos).
- Promote BD + `completed` **solo** tras `finalized(rotationId)`.
- `finalize` / `finalized` duplicados: idempotentes; reintentables.
- Pérdida: backend reintenta `finalize`; **no** retira hash viejo.
- Límite sin `finalized` → `failed_needs_operator` **conservando ambos hashes**.
- Firmware: timeout local vuelve a old **solo** si no recibió `finalize`.

### 6.6 Idempotencia

Duplicados prepare/commit/abort/finalize/finalized/saved/connected: no-ops
seguros.

### 6.7 Legacy F4-B

**Retirado en C7** (`b698181`): topics legacy `credentials` / `credentials/ack`,
`rotateCredentialsWithHandover`, y `POST …/rotate-credentials`.

Orden de despliegue obligatorio (incompatible): **firmware F4 compatible
antes que backend C7**. Hard-rotate HTTP público permanece 410 (política C3C).

---

## 7. Máquina de estados (congelado)

```
pending_delivery
  → pending_device_save
  → pending_broker_cutover
  → pending_proof
  → pending_finalize
  → completed
  | aborted
  | failed_needs_operator
```

No-terminales (unique parcial): los cinco `pending_*` anteriores.

### 7.1 Transiciones

| Desde | Evento | Hacia | Efecto |
|-------|--------|-------|--------|
| — | Start (flag permite **nuevas**; online) | `pending_delivery` | Fila + pending hash |
| `pending_delivery` | Prepare OK | `pending_device_save` | Auth solo current |
| `pending_delivery` | Crash pre-publish | `aborted` | Nuevo `rotationId` para reintento |
| `pending_device_save` | `saved` OK | `pending_broker_cutover` | Gracia actual+pending |
| `pending_device_save` | error/timeout | `aborted` | |
| `pending_broker_cutover` | `commit` | `pending_proof` | |
| `pending_proof` | Proof §6.4 (relojes Nest) | `pending_finalize` | Publish `finalize` |
| `pending_proof` | Timeout / firmware a old | `aborted` | |
| `pending_finalize` | `finalized` | `completed` | Promote BD; clear pending |
| `pending_finalize` | Pérdida msgs | `pending_finalize` | Retry `finalize` |
| `pending_finalize` | Límite | `failed_needs_operator` | Ambos hashes |
| Terminal | Msgs tardíos | no-op | |

### 7.2 Timeouts

| Clave | Default | Aplica |
|-------|---------|--------|
| `CREDENTIAL_ROTATION_PREPARE_TIMEOUT_MS` | 30000 | `pending_device_save` |
| `CREDENTIAL_ROTATION_PROOF_TIMEOUT_MS` | 60000 | `pending_proof` |
| `CREDENTIAL_ROTATION_FINALIZE_TIMEOUT_MS` | 60000 | `pending_finalize` |
| `CREDENTIAL_ROTATION_DEVICE_FINALIZE_TIMEOUT_MS` | ≤ Nest finalize | Firmware sin `finalize` → old |

### 7.3 Exclusividad

Unique parcial + `FOR UPDATE` Device. Idempotencia `rotationId` mientras
recuperable.

### 7.4 Recovery

| Escenario | Acción |
|-----------|--------|
| Flag off, sin no-terminales | No mutar filas al boot |
| Flag off, con no-terminales | Auth gracia + recovery finalize/commit **siguen**; no iniciar nuevas |
| Crash Nest `pending_finalize` | Re-publish finalize; no promote hasta `finalized` |
| Crash pre-saved (MQTT listo, recovery permitida) | `aborted`; nuevo rotationId |
| Firmware timeout sin finalize | Old; Nest proof → abort |
| Firmware finalize | Durable promote **luego** `finalized`; corte pre-durable → retry finalize OK |

---

## 8. Precondición operacional

1. Handover prod: MQTT autenticado+cifrado (TLS). No implementar TLS aquí.
2. Mosquitto plano: test/dev; ACL/smoke sin gracia dual-hash.
3. Runbook EMQX HTTP; no ejecutar en slice.
4. Enable prod: precondiciones HTTP documentadas + validadas externamente.

---

## 9. Modelo de datos

### 9.1 Enum snake_case (Prisma + SQL idénticos)

`pending_delivery` | `pending_device_save` | `pending_broker_cutover` |
`pending_proof` | `pending_finalize` | `completed` | `aborted` |
`failed_needs_operator`

### 9.2 Tabla `DeviceCredentialRotation`

Campos como antes; **nota normativa:**

- `pendingAuthAt` = clock Nest al aceptar auth pending.
- `connectedAt` = clock Nest al recibir `connected` (solo si ya había
  `pendingAuthAt`).
- `proofHeartbeatAt` = clock Nest al recibir heartbeat con recepción >
  `connectedAt`.

Ignorar cualquier timestamp en JSON del device para estas columnas.

Unique parcial incluye `pending_finalize`. FK → `Device.id`.

### 9.3 `/mqtt/auth`

Current siempre (si válido). Pending solo en cutover|proof|finalize.
Aplica **aunque** `CREDENTIAL_LIFECYCLE_ENABLED=false` si hay rotación
no-terminal en esos estados.

### 9.4 Hard rotate

Privado a `/provision`. HTTP público restringido/eliminado en **implement C3**.
Recovery offline documentada; nunca happy-path online.

### 9.5 NVS-A

`mqtt_s0`/`mqtt_s1` = activo dual actual. `mqtt_pend` = pending. No reinterpretar
slots.

---

## 10. API admin

| Endpoint | Flag |
|----------|------|
| Start lifecycle | Requiere flag **true** (nuevas) |
| Abort / status / recovery msgs | Operan sobre no-terminales aunque flag false (drain) |
| Disable flag con activos | Rechazar o modo drain; no cortar gracia |

RBAC + tenant. Audit sin secretos.

---

## 11. Firmware

1. prepare → `mqtt_pend` only; `saved`/`error`.
2. commit → reconnect pending; timeout local; `connected` tras connect OK.
3. finalize → **hacer durable** la promoción active NVS; **después** publicar
   `finalized`. Si se corta antes de durable, retry `finalize` es seguro
   (re-promote idempotente).
4. abort / timeout sin finalize → old.
5. No log password.

---

## 12. User stories (resumen)

US1 happy path proof+finalize; US2 proof timeout abort; US3 finalize loss →
retries/`failed_needs_operator`; US4 crash Nest; US5 offline; US6 RBAC;
US7 flag off mid-flight no rompe gracia; US8 connected sin pendingAuthAt
ignorado; US9 HB pre-connectedAt ignorado.

---

## 13. Matriz de pruebas

| Capa | Cobertura |
|------|-----------|
| Unit auth | gracia + flag off con no-terminal |
| Unit state | relojes Nest; connected sin auth; HB viejo; pending_finalize; concurrent starts |
| E2E | **Mock transporte MQTT** + llamadas reales `/mqtt/auth`, **o** EMQX local HTTP auth. **No** Mosquitto passwd para dual-hash. Nunca EMQX prod |
| Firmware native | durable-before-finalized; timeout→old; power-loss; retry finalize |
| Smoke Mosquitto | Solo ACL/topics sin gracia real (opcional) |
| Placa | VALIDATION_PENDING |

---

## 14. Criterio de hecho

**IMPLEMENTATION_COMPLETE** tras C1–C7 + docs C8 con evidencia local (§status).

**DONE / deploy-ready** solo cuando además:

- authenticator HTTP EMQX lab validado (runbook, sin apply cloud desde el slice);
- smoke de placa con MQTT TLS OK;
- flag default false; enable prod solo con precondiciones externas;
- sin secretos en logs/BD reversible.

Hasta entonces: **VALIDATION_PENDING**. No marcar DONE.

---

## 15. Archivos previstos

In: prisma, credential-lifecycle, mqtt-auth, mqtt.service/types, ACL topics,
firmware NVS-A + handlers, tests, docs, env.

Out: OTA, frontend, `.cursor/`, EMQX cloud apply, TLS impl, Secure Boot,
Flash Encryption, command ACK/QoS, ACL general.

---

## 16. Orden de implementación (congelado)

| Commit | Contenido |
|--------|-----------|
| C1 | DB + unique parcial + flag default false |
| C2 | Tests backend (state/auth) |
| C3 | Backend/auth/protocol + **restringir/eliminar HTTP público hard-rotate** |
| C4 | Tests firmware native |
| C5 | Firmware NVS-A (durable promote antes de `finalized`) |
| C6 | E2E mock MQTT + `/mqtt/auth` (o EMQX local HTTP) |
| C7 | Retirar **solo F4-B** tras C5/C6 + compat firmware |
| C8 | Docs + runbook EMQX HTTP (sin ejecutar) |

---

## 17. Referencias

- `AGENTS.md`
- F3A @ `5cad373`
- `specs/020-f4-credential-lifecycle/plan.md` (este freeze)
