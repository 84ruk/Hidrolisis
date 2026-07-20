# Spec 023 — OTA robusta (ESP32)

**Feature Branch**: `023-robust-ota`
**Created**: 2026-07-18
**Status**: `IMPL_COMPLETE_LAB — NO-GO producción/W1+` (T060/T061 · 2026-07-19). Checklist requisitos **PASS**; **no** autoriza piloto/producción ni W1/W2. Ver `T061_LIMITS.md`.
**Input**: Inventario F6-A + diseño OTA robusta; slices 023-A…F ejecutados bajo Gates humanos

**Slices previstos (orientativos):**

| Slice | Enfoque |
|-------|---------|
| **023-A** | Esta spec + plan + tasks + checklist (solo docs) |
| **023-B** | Decisiones técnicas: algoritmo/librería de firma, serialización canónica, timeouts numéricos, anclaje de clave |
| **023-C+** | Implementación por fases (confirmación/rollback → firma → gates → rollout) tras OK humano |

---

## 1. Problem statement

Hoy el OTA (F6-A) descarga un binario por URL tokenizada, verifica **SHA-256** en streaming y reinicia, pero:

- no hay **manifesto firmado**;
- el device **casi nunca** publica `success`;
- el rollback del bootloader probablemente **no está habilitado de verdad**;
- `markBootValid` ocurre demasiado pronto (sin healthcheck);
- no hay gates operativos (agitación / commissioning) ni isolation tenant completa en deploy;
- backend y edge pueden divergir (`APPLYING` stuck).

Se necesita una feature dedicada de **OTA robusta** sin mezclarla con movimiento, Modbus, B-06, 021 ni provisioning general.

---

## 2. Goals

1. Definir contrato de **manifest firmado** (campos, canonicidad, cadena de confianza de claves).
2. Definir **anti-rollback** de versión y **boot-confirmation** con healthcheck local antes de `markBootValid`.
3. Definir **gates** backend + edge: solo OTA si el último estado edge es **idle y fresco**; si no → `GATE_SKIPPED`.
4. Definir **máquina de estados** de deployment, auditoría, tenant isolation, canary y recuperación.
5. Separar Secure Boot / Flash Encryption como feature/factory **distinta**.
6. Dejar algoritmos de firma, librerías y timeouts numéricos como **TBD → 023-B** (no inventar valores aquí).

---

## 3. Non-goals (fuera de alcance)

| Área | Motivo |
|------|--------|
| Modbus / RS485 / mapa de drive | Feature 026 (u otras); OTA no escribe drive |
| Movimiento / `agitatorRpm` / Pre-Motion / B-06 | Safety e intención de proceso; OTA solo **lee** gates |
| `021-stop-command-idempotency` / STOP heater-pump | Intocable |
| Provisioning general F3/F3A / SoftAP | Identidad previa; no redefinir claim |
| Secure Boot v2 / Flash Encryption / eFuse | Feature/factory separada (`SECURITY_HARDWARE_PLAN`) |
| Frontend cosmético | Fuera por defecto (`AGENTS.md`) |
| Inventar algoritmo/librería de firma o timeouts concretos | **023-B** |
| Crear `Device.agitatorIntentActive` en 023-A | Fuente autoritativa del snapshot edge = **TBD** |
| Bacillus / QoS-ACK general de comandos de proceso | Fuera |

---

## 4. Actors and flows

| Actor | Acción |
|-------|--------|
| SUPERADMIN / ADMIN (tenant-scoped) | Sube release, firma/asocia manifest, lanza deploy/canary, pause/resume, recovery |
| Backend Nest | Valida gates, emite trigger MQTT con manifest firmado, audita, watchdog de confirmación |
| ESP32 (edge) | Revalida firma + gates locales; descarga; verifica hash; aplica; healthcheck; confirma o deja rollback |
| Operador | Observa estados; no recibe secretos/tokens en UI de audit |

**Identidad:** `tenantId` y pertenencia de device **siempre** server-side. El manifest puede **vincular** `deviceId`/`tenantId` ya autorizados; el device no aporta tenant de confianza.

---

## 5. Threat model

| Amenaza | Mitigación normativa (023) |
|---------|----------------------------|
| Imagen alterada en tránsito o storage | SHA-256 del artefacto en manifest + verificación streaming; TLS obligatorio en descarga |
| Manifest replay / downgrade | `versionInt` estrictamente superior a confirmada (recovery downgrade **prohibido** en 023-A; TBD 023-B); `issuedAt`/`expiresAt` firmados; firma canónica |
| URL / token de download filtrado | Token de un solo uso o corta vida (política TBD 023-B); no loguear token; audit sin secretos |
| Dispositivo equivocado | Manifest ata `deviceId` (y tenant server-side en backend); edge rechaza si no coincide identidad local |
| Actualización interrumpida | Abort de escritura deja slot activo intacto; no `markBootValid` |
| Boot fallido / app nueva inestable | Partición OTA + rollback real; healthcheck **local** (sin MQTT/Wi‑Fi); confirmación remota separada; `timed_out` ≠ rollback garantizado |
| Backend/edge state desactualizado | Estados explícitos (§8); watchdog; recovery runbook; no afirmar SUCCESS sin confirmación |

**Firma ≠ TLS:** TLS protege el canal; la firma del manifest autentica el origen y la integridad del **metadato de update**. Ambos son obligatorios; uno no sustituye al otro.

---

## 6. Signed manifest (normative fields)

Campos **obligatorios** en el material firmado (serialización canónica — formato exacto TBD en 023-B). La firma MUST cubrir **exactamente** este conjunto (más el campo `target` como identificador de board/familia; alias documental `board` = `target`):

| Campo | Rol |
|-------|-----|
| `schemaVersion` | Versión del esquema de manifest |
| `keyId` | Identificador de clave de firma |
| `target` | Objetivo de build (board/familia) |
| `channel` | p. ej. `stable` \| `canary` \| `recovery` (enum exacto TBD) |
| `version` | Semver legible |
| `versionInt` | Entero **monotónico** de anti-rollback |
| `updateId` | Identidad de esta orden de update (binding) |
| `deviceId` | Dispositivo destinatario (binding) |
| `sizeBytes` | Tamaño esperado del artefacto |
| `sha256` | Hex del binario |
| `issuedAt` | Emisión del manifest (clock de autoridad de firma / backend) |
| `expiresAt` | Caducidad del manifest |
| `signature` | Firma sobre la serialización canónica de **todos** los campos anteriores de esta tabla **excepto** `signature` |

**Congelados en 023-A (no “p. ej.”):**
`schemaVersion`, `keyId`, `target`, `channel`, `version`, `versionInt`, `updateId`, `deviceId`, `sizeBytes`, `sha256`, `issuedAt`, `expiresAt`.

**URL / token de descarga:** política exacta de transporte (cómo se entrega la URL o el token) = **TBD 023-B**. MUST NOT permitir cambiar artefacto (`sha256`/`sizeBytes`), `target` o binding (`deviceId`/`updateId`) sin invalidar firma y/o hash.

**Reglas:**

1. La firma cubre el conjunto canónico obligatorio; el campo `signature` **no** se incluye en el material firmado.
2. **Raíz de confianza:** la raíz de confianza debe estar anclada de forma inmutable o protegida contra modificación no autorizada. NVS solo puede almacenar un keyset secundario si está verificado por una raíz inmutable. (Mecanismo concreto de anclaje = TBD 023-B; NVS **no** es equivalente a raíz.)
3. **Rotación de claves** MUST usar cadena de confianza (nueva clave firmada por raíz o intermediario confiable); rechazo de `keyId` desconocido → fail-closed.
4. Algoritmo y librería de firma: **TBD 023-B** (no fijar Ed25519/RSA/etc. en 023-A).
5. Descarga del binario: **TLS requerido** además de firma del manifest.

---

## 7. Anti-rollback and boot confirmation

1. Rechazar update cuya `versionInt` **no sea estrictamente superior** a la versión **confirmada** persistida en el device. **Recovery downgrade policy = TBD 023-B; no está permitido por 023-A.** Hasta diseñar esa excepción con cadena de confianza, `versionInt` MUST ser siempre estrictamente superior (incluido canal `recovery`).
2. Usar esquema de particiones OTA dual + `otadata` con **rollback real** del bootloader (habilitación sdkconfig real — detalle en plan/023-B).
3. Tras flash y reboot, la nueva app permanece **pending** hasta healthcheck **local** exitoso.
4. **Healthcheck local** (criterios exactos TBD 023-B) MUST basarse en salud de la imagen/runtime en el device (p. ej. arranque estable, self-checks locales). MUST NOT depender de MQTT ni Wi‑Fi: una caída de red MUST NOT provocar rollback de una imagen sana.
5. **Confirmación al backend** es **posterior y separada** del healthcheck local: tras healthcheck OK → `markBootValid` (o equivalente) localmente; luego, cuando haya conectividad, publicar confirmación remota.
6. Estado **desconocido** o **fallo** del healthcheck **local** → **MUST NOT** `markBootValid`; permitir rollback automático / reportar fallo local.
7. Si el backend no recibe confirmación remota → estado `timed_out` significa **“estado remoto no confirmado”**, **no** “el dispositivo necesariamente revirtió”.

---

## 8. Deployment states (normative names)

Estados de deployment (backend; edge reporta eventos que alimentan transiciones):

| Estado | Significado |
|--------|-------------|
| `queued` | Aceptado para despliegue; aún no en descarga |
| `gate_skipped` | Gate backend o edge rechazó (idle/fresco/commissioning/etc.) |
| `downloading` | Descarga en curso |
| `verifying` | Verificación de integridad/firma en curso |
| `pending_confirmation` | Flash aplicado / reboot; esperando confirmación de boot |
| `confirmed` | Boot confirmado (éxito de update) |
| `timed_out` | Backend no recibió confirmación remota a tiempo (timeout TBD 023-B). **≠** rollback garantizado en device |
| `rolled_back` | Bootloader/edge revirtió al slot anterior (evidencia local/reportada) |
| `failed` | Fallo terminal (hash, firma, I/O, etc.) |

**Nota:** F6-A usa otros nombres (`PENDING`, `APPLYING`, `SUCCESS`…). 023 redefine el modelo; el mapeo de migración es tarea de implementación, no de 023-A.

---

## 9. Operational gates

### 9.1 Backend

- Solo **solicita** (emite trigger) si el **último estado edge** conocido es explícitamente **idle** y **fresco**.
- **Frescura:** el backend MUST calcular “fresco” con su propio `receivedAt` del heartbeat/snapshot (clock de recepción Nest/server), **no** con la hora del ESP32. Ventana numérica = TBD 023-B.
- El edge **no** aporta la autoridad de frescura remota; solo reporta estado.
- Debe aplicar **tenant isolation** en deploy.
- Si estado edge **activo**, **viejo** (según `receivedAt` server-side) o **desconocido** → no trigger productivo; registrar `gate_skipped` (o equivalente) con `reason`.

### 9.2 Edge

- **Revalida localmente** antes de cualquier escritura flash.
- El edge decide solo su estado local: `idle` / `active` / `unknown` (y aplica gates locales). No usa su RTC para autorizar frescura del backend.
- Activo o desconocido (local) → `GATE_SKIPPED` (no flash).
- `sensorMode` (p. ej. commissioning) MAY bloquear OTA **adicionalmente**; **MUST NOT** usarse como gate de movimiento ni como sustituto de idle.

### 9.3 Intención de agitación (TBD fuente)

- **No** crear aún `Device.agitatorIntentActive` en este slice documental/implementación temprana.
- La **fuente autoritativa del snapshot edge** (qué significa “idle”) queda **TBD** (coordinación futura con 026 / telemetría / heartbeat — sin mezclar Modbus en 023).
- Tras un update confirmado: el edge **limpia** cualquier intención de agitación residual post-reboot; **MUST NOT** auto-resume movimiento.

---

## 10. Deployment, canary, audit, recovery

| Capacidad | Norma |
|-----------|--------|
| Tenant isolation | Deploy y listados scoped; sin confiar tenant del device payload |
| Canary | Rollout gradual por cohort/canal; pause/resume |
| Recovery | Procedimientos para `timed_out` / `rolled_back` / stuck; re-trigger idempotente donde aplique |
| Auditoría | MUST registrar `updateId`, `version`/`versionInt`, `deviceId`, `tenantId`, `reason`/outcome; **MUST NOT** secretos, tokens en claro, hashes de password |

---

## 11. User scenarios & acceptance

### User Story 1 — Manifest íntegro y anti-downgrade (P1)

**Independent Test:** Vectores de manifest (firma válida/inválida, hash mismatch, versionInt no superior) sin hardware de planta.

1. **Given** manifest con firma válida y `versionInt` superior, **When** edge valida, **Then** puede proceder a descarga.
2. **Given** firma inválida o campos alterados, **When** edge valida, **Then** rechaza sin flash → `failed` o `gate_skipped` según fase.
3. **Given** `versionInt` ≤ confirmada, **When** se ofrece update (cualquier canal en 023-A, incluido `recovery`), **Then** rechazo anti-rollback.

### User Story 2 — Gates idle/fresco (P1)

1. **Given** último estado edge idle y fresco, **When** admin despliega, **Then** backend emite trigger.
2. **Given** estado activo, viejo o desconocido, **When** se intenta deploy, **Then** `gate_skipped` y sin escritura flash.
3. **Given** edge recibe trigger pero localmente ya no está idle, **When** revalida, **Then** `GATE_SKIPPED`.

### User Story 3 — Confirmación / timeout / rollback (P1)

1. **Given** flash OK y healthcheck **local** OK (sin exigir MQTT/Wi‑Fi), **When** edge valida boot, **Then** `markBootValid` local; la confirmación remota al backend es posterior/separada → `confirmed` cuando llegue.
2. **Given** healthcheck local fallo o desconocido, **When** evalúa boot, **Then** no `markBootValid`; eventual `rolled_back` o `failed`.
3. **Given** sin confirmación **remota** en ventana, **When** watchdog backend, **Then** `timed_out` = estado remoto no confirmado (no implica rollback del device).

### User Story 4 — Tenant, ACL, idempotencia (P2)

1. **Given** admin de tenant A, **When** deploy a device de tenant B, **Then** denegado.
2. **Given** mismo `updateId` / redeploy idempotente, **When** reintento, **Then** sin doble efecto dañino documentado.
3. **Given** ACL MQTT, **When** device no autorizado, **Then** no puede publicar status falsos de otros devices (regresión ACL).

### Edge cases

- Token/URL filtrado antes de uso.
- Pérdida de red a mitad de download.
- Canary pause a mitad de cohort.
- Recovery downgrade (prohibido en 023-A; política = TBD 023-B).
- Rotación de `keyId` con devices en campo.
- Pérdida de red tras boot sano: no rollback; `timed_out` remoto posible.

---

## 12. Functional requirements

- **FR-001**: Manifest MUST incluir los campos de §6 y firma sobre serialización canónica.
- **FR-002**: TLS MUST usarse en descarga de artefacto; firma MUST NOT reemplazar TLS.
- **FR-003**: Edge MUST rechazar `versionInt` no estrictamente superior a la confirmada. Recovery downgrade no permitido en 023-A (TBD 023-B).
- **FR-004**: Healthcheck local MUST NOT depender de MQTT/Wi‑Fi; fallo/desconocido local → no `markBootValid`. Confirmación al backend es posterior/separada. `timed_out` = remoto no confirmado ≠ rollback garantizado.
- **FR-005**: Backend MUST NOT trigger si estado edge no es idle+fresco según `receivedAt` server-side; edge MUST revalidar estado local idle/active/unknown.
- **FR-006**: Estados de deployment MUST alinearse a §8.
- **FR-007**: Audit MUST incluir updateId/version/device/tenant/reason y MUST NOT secretos.
- **FR-008**: Update confirmado MUST limpiar intención de agitación; MUST NOT auto-resume.
- **FR-009**: 023 MUST NOT modificar 021, Modbus de movimiento, B-06/Pre-Motion, ni provisioning general.
- **FR-010**: Secure Boot / Flash Encryption quedan fuera; MAY referenciarse como dependencia externa.

### Decisiones diferidas a 023-B

- Algoritmo y librería de firma.
- Formato exacto de serialización canónica (campos firmados ya congelados en §6).
- Timeouts (frescura por `receivedAt`, confirmación remota, token TTL).
- Mecanismo concreto de anclaje inmutable de raíz y rotación (NVS solo keyset secundario verificado).
- Política de delivery URL/token (sin permitir mutar artefacto/target/binding sin invalidar firma/hash).
- Recovery downgrade policy (prohibida hasta diseñarla).
- Fuente autoritativa del snapshot “idle” en edge.

---

## 13. Success criteria (documentales 023-A)

1. Spec/plan/tasks/checklist existen y son revisables por humano.
2. Amenazas §5 y estados §8 están explícitos.
3. Ningún valor inventado de timeout/algoritmo se presenta como congelado.
4. Separación clara respecto a 021, 026/Modbus/B-06, F3, Secure Boot.

**Implementation success** (post-023-B+): ver `tasks.md` y checklist; no aplica a este draft documental solo.

---

## 14. Assumptions

- Particiones OTA dual ya disponibles vía PlatformIO `min_spiffs` (o equivalente documentado).
- Device ya provisionado y autenticado en MQTT antes de OTA.
- F6-A es línea base a endurecer, no a preservar byte-a-byte.

---

## 15. References (inventario, no normas)

- `firmware/src/ota/OtaManager.*` (F6-A)
- `backend/src/ota/*`
- `firmware/SECURITY_HARDWARE_PLAN.md` (Secure Boot/Flash Enc — **otra** feature)
- `AGENTS.md` — **023 ≠ planta lista** (T061); límites permanentes
- `T060_RELEASE_READINESS.md` — PASS checklist + NO-GO prod/W1+
- `T061_LIMITS.md` — condiciones para retirar el NO-GO

---

## 16. Límites operativos (T061) — 023 no equivale a planta lista

**Norma:** checklist PASS + lab W0 PASS **no** autorizan piloto industrial, producción, W1/W2 ni la afirmación “planta lista”.

Residual explícito hasta nueva autorización humana:

- **T012** — **Cerrado** (`OTA_TIMEOUTS_T012.md`): token ≤ manifest 15 min; HTTP 60 s ≠ techo total.
- **W1 / W2** — canary multi-device con OK humano; fuera de alcance actual.
- **Validación eléctrica / HIL** — no sustituida por tests OTA unitarios/e2e de lab.
- **Operaciones productivas** — SOP/LOTO/on-call fuera de este feature.
- **Secure Boot / eFuse** — feature/factory separada.

Condiciones mínimas para retirar el NO-GO: ver `T061_LIMITS.md` §4 (no solo CI verde).
