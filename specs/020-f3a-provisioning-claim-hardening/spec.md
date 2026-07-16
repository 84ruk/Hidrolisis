# Spec 020-F3A — Provisioning claim authentication hardening

**Status:** DONE
**Branch:** `feature/020-f3a-provisioning-claim-hardening`
**Base:** `chore/remove-local-mosquitto-passwd` (`c494bd8`) atop integration snapshot `714cbd2`
**Predecessor:** 020-F3 claim HMAC v0 (compatible) — residual race and policy gaps
**Spec freeze commits:** `63375d6`, `e83ba1b`

**Validation status (2026-07-16, entorno local dedicado):**

- Unit tests (claim-token, provision, app-config, devices generate): **PASS** (previos)
- E2E `provision-f3` vs `localhost:5434` / `reactor_db_test`: **PASS** (9/9)
- Firmware native `test_claim_token_length` (PlatformIO aislado `uvx`, no global): **PASS** (2/2)
- SoftAP en placa física: **no ejecutado** en esta fase (fuera de alcance VALIDATE local)
- Defectos corregidos en validate: fixture e2e broker-fail alineado a consume-before-rotate; `TOKEN_V1_LEN` SoftAP **34** (no 35)

---

## 1. Problem statement

El candidato F3 en `714cbd2` firma claims con HMAC truncado a 64 bits sobre
`rawToken:mac`, permite legacy en strict desactivado, y rota credenciales MQTT
**antes** de consumir el claim. Dos `POST /provision` concurrentes pueden
desalinear la password entregada al dispositivo y la del broker.

F3A endurece autenticación del claim **sin** romper el onboarding en modo
compatible y **sin** ampliar a OTA, frontend, TLS de transporte, ni handover F4.

---

## 2. Goals

1. Congelar claim **v1** con material firmado explícito y firma de 128 bits.
2. Fail-closed: `CLAIM_STRICT=true` exige `CLAIM_SECRET` válido al **arranque**
   en cualquier `NODE_ENV`.
3. En strict: errores de firma, expiración, MAC y autorización se exponen como
   `TOKEN_INVALID` / HTTP 401 (sin oráculo).
4. Eliminar la carrera rotate-before-consume: **reservar/consumir claim de forma
   atómica antes** de `rotateCredentials`, con **como máximo una** rotación por
   claim; fallo posterior a la reserva invalida el claim (operador genera código nuevo).
5. Firmware: ampliar longitud máxima del campo claim a **40** caracteres (portal
   SoftAP + buffers), sin cambios OTA/TLS.

---

## 3. Non-goals (fuera de alcance)

| Área | Motivo |
|------|--------|
| OTA robusta / particiones / firmas de firmware | Feature OTA dedicada |
| Frontend / UI admin | Fuera de este slice |
| TLS en tránsito, Secure Boot, Flash Encryption | Endurecimiento de plataforma |
| Bacillus / perfiles de proceso | Dominio de proceso |
| QoS/ACK de comandos MQTT | F4+ |
| Credential handover graceful F4 | Ya separado; no mezclar |
| Reescritura de `714cbd2` / history rewrite | Política de remediación S0 |
| Migración Prisma nueva | Solo si la implementación demuestra necesidad; default: no |

---

## 4. Actors and flows

| Actor | Acción |
|-------|--------|
| ADMIN / SUPERADMIN (tenant-scoped) | `POST /devices/:deviceId/provision/generate` con `boundMac` |
| Operador en SoftAP | Pega wire claim (v1 o legacy según modo) |
| ESP32 | `POST /provision` `{ claimToken, macAddress }` — sin `deviceId`/`tenantId` |
| Backend | Valida, reserva claim, rota MQTT una vez, responde credenciales |

El **tenant** y el **deviceId** de identidad MQTT se resuelven solo desde BD /
contexto admin; nunca desde el payload del dispositivo.

---

## 5. Frozen decisions (normative)

### 5.1 Wire format — claim v1

Formato exacto (case-sensitive en la firma):

```
v1.<RAW8>.<SIG_BASE64URL_22>
```

| Segmento | Regla |
|----------|--------|
| `v1` | Prefijo de versión literal (minúsculas) |
| `RAW8` | Exactamente 8 caracteres `A-Z0-9` (charset provisioning; mayúsculas) |
| `SIG_BASE64URL_22` | HMAC-SHA-256 truncado a **16 bytes**, encoded **Base64URL sin padding** → longitud fija **22**. **Case-sensitive.** |

Longitud wire: `"v1."` (3) + RAW8 (8) + `"."` (1) + SIG22 (22) = **34** caracteres (cabe en límite firmware 40).

**Normalización del wire en el DTO:**

- Solo se aplica `trim()` al token recibido.
- **Nunca** aplicar `toUpperCase()` (ni lower) al token v1 completo.
- Tras parsear: `rawToken` se valida contra `^[A-Z0-9]{8}$`; la firma se conserva
  **byte por byte** (sin cambiar mayúsculas/minúsculas de Base64URL).

### 5.2 Algoritmo y truncación

- Algoritmo: **HMAC-SHA-256**.
- Truncación: primeros **16 bytes** del digest (128 bits).
- Encoding de firma: **Base64URL** sin `=` de padding (alfabeto RFC 4648 §5).
- **Compare v1 (normative):** decodificar `SIG_BASE64URL_22` a **exactamente 16
  bytes**; comparar con `timingSafeEqual` sobre esos bytes frente al truncado
  esperado. Base64URL malformado, no decodable, o cuya decodificación no produce
  exactamente 16 bytes → fallo (firma inválida). No comparar por string ASCII
  como camino primario; no normalizar case antes de decodificar.

### 5.3 Canonicalización v1 (byte-a-byte) — NORMATIVE

El material firmado es exactamente esta secuencia de bytes UTF-8, **sin**
newline final:

```
v1\nrawToken=<RAW8>\ndeviceId=<Device.deviceId almacenado>\nboundMac=<AA:BB:CC:DD:EE:FF>\nexpiresAt=<UNIX_EPOCH_SECONDS>
```

Reglas:

| Campo | Origen / forma |
|-------|----------------|
| `rawToken` | RAW8 del wire (`A-Z0-9` × 8) |
| `deviceId` | **Exclusivamente** `Device.deviceId` de la fila encontrada en BD (nunca del body del dispositivo) |
| `boundMac` | Siempre normalizado a mayúsculas hex y separadores `:` → `AA:BB:CC:DD:EE:FF` |
| `expiresAt` | Segundos UTC enteros (Unix epoch), decimal ASCII sin ceros a la izquierda salvo el valor `0` |

**Strict:** el canónico **no** puede usar `boundMac` vacío ni omitido. Debe ser
el MAC persistido normalizado (`AA:BB:…`), idéntico al MAC del request.

**Compatible (v1 sin binding):** si no hay `boundMac` persistido, el plan de
implementación puede definir el valor canónico permitido fuera de strict; en
**strict** está prohibido firmar o verificar con `null`/`''`.

Ejemplo ilustrativo (no normativo de valores):

```
v1\nrawToken=ABCD2345\ndeviceId=reactor-001\nboundMac=AA:BB:CC:DD:EE:FF\nexpiresAt=1710000000
```

Cualquier desviación de bytes (orden, labels, separadores, case de MAC, encoding
de `expiresAt`) invalida la firma.

### 5.4 boundMac

| Modo | `boundMac` |
|------|------------|
| **strict** (`CLAIM_STRICT=true`) | **Obligatorio** en generate, persistido en BD, normalizado, y **exactamente igual** al MAC del request; ausencia/`null`/`''` → rechazo |
| compatible | Opcional (comportamiento F3 actual permitido) |

En strict, verify exige:

1. `provisioningBoundMac` persistido (no null).
2. Valor normalizado `AA:BB:CC:DD:EE:FF`.
3. Igualdad exacta con `macAddress` del request (ya normalizado).

No aceptar `null` ni cadena vacía en la firma canónica ni en el consume strict.

**Disclaimer (normative):** `boundMac` es **binding operativo**, no identidad
criptográfica. Una dirección MAC puede ser suplantada. No sustituye identidad
de hardware, Secure Boot ni Flash Encryption — todos **fuera de alcance** de F3A.

### 5.5 Modos de operación (transición cerrada)

| Modo | `CLAIM_SECRET` | `CLAIM_STRICT` | Acepta |
|------|----------------|----------------|--------|
| Legacy | ausente / inválido | `false` | **solo** legacy `RAW8` (8 chars, sin firma) |
| Compatible | válido **≥16** chars | `false` | `RAW8`, v0 `RAW8.HEX16`, y **v1**; warning/auditoría para `RAW8` y v0 |
| Strict | válido **≥32** chars (cualquier `NODE_ENV`) | `true` | **solo v1** con MAC ligada; **jamás** v0/legacy |

**Validez de `CLAIM_SECRET`:**

- **Strict:** secreto válido = mínimo **32** caracteres en **cualquier**
  `NODE_ENV` (dev/test/prod). Menos de 32 → fail-closed al arranque.
- **Compatible** (`CLAIM_STRICT=false`): mínimo **16** caracteres puede servir
  para firmar/verificar; 16–31 **no** habilita strict.

**Fail-closed de arranque:** si `CLAIM_STRICT=true` y `CLAIM_SECRET` no cumple
mínimo 32 caracteres (ausente, vacío o corto), el proceso **no arranca** en
**cualquier** `NODE_ENV`.

### 5.6 v0 / legacy

- Legacy: exactamente ocho caracteres `A-Z0-9` sin firma.
- v0 firmado F3: `RAW8.HEX16` (HMAC hex truncado) — permitido **solo** en
  compatible (`CLAIM_SECRET` válido + `CLAIM_STRICT=false`), con warning/auditoría.
- **v0/legacy jamás en strict.**

### 5.7 Nonce / replay

- El `rawToken` de un solo uso (hash en BD, consume atómico) es el **nonce**.
- No se introduce tabla de nonces adicional en este slice salvo necesidad
  demostrada.

### 5.8 Orden atómico (normative — corrige carrera F3)

```
1. Validar formato + firma + binding + expiry + isAllowed (lectura)
2. Reservar/consumir claim de forma atómica (invalidar hash/código en BD)
   → si count=0: TOKEN_INVALID (carrera o ya usado)
3. rotateCredentials exactamente una vez
4. Si rotate falla tras reserva exitosa:
   - NO reactivar el mismo claim
   - Responder BACKEND_UNAVAILABLE (o código estable documentado)
   - Operador DEBE generar un código nuevo
5. Auditar + responder credenciales MQTT
```

**`updateMany` — where de consume (normative):**

- **Strict:** exigir MAC ligada en el predicado:

  `provisioningBoundMac: macNormalized`

  (igualdad exacta al MAC del request normalizado). **Prohibido** usar
  `OR: [{ provisioningBoundMac: null }, …]` en strict.

- **Legacy / compatible:** el predicado `OR: [ { provisioningBoundMac: null },
  { provisioningBoundMac: macNormalized } ]` es **exclusivo** de estos modos
  (claims sin binding o con binding opcional).

Invariantes:

- **Máximo una** llamada a `rotateCredentials` por claim consumido.
- Nunca devolver al cliente un secret de una rotación que perdió la carrera.
- Tras reserva, el claim no es reutilizable aunque falle el broker.

### 5.9 Errores externos en strict

En `CLAIM_STRICT=true`, los siguientes casos responden **HTTP 401** con
`code: TOKEN_INVALID` (mensaje genérico, sin filtrar causa):

- firma inválida / malformada / case alterado en Base64URL
- claim expirado
- MAC no autorizada / boundMac mismatch
- dispositivo no autorizado (`isAllowed=false` u equivalente de autorización
  del claim)

`BACKEND_UNAVAILABLE` / 503 permanece para fallos de infraestructura tras
reserva (sin revelar detalles internos).

En modo compatible/legacy no-strict se pueden conservar códigos diferenciados
actuales (`TOKEN_EXPIRED`, `DEVICE_NOT_AUTHORIZED`) para operadores.

### 5.10 Firmware

- Ampliar máximo del campo claim (SoftAP input + buffers) a **40** caracteres.
- Seguir enviando solo `{ claimToken, macAddress }`.
- **No** implementar validación HMAC en dispositivo en este slice.
- **No** cambios OTA, TLS, Secure Boot ni particiones.

### 5.11 Logs y secretos

- No loguear `CLAIM_SECRET`, wire claim completo, `mqttPassword`, ni hashes
  recuperables.
- Logs internos pueden incluir `deviceId` e IP; no el rawToken en claro en prod.
- Fixtures/tests: secretos sintéticos solo en env de test; nunca en snapshots
  públicos.

### 5.12 Multi-tenant

- Generate sigue sujeto a `assertTenantAccessToDevice`.
- Provision público no acepta tenant en body; el device ya tiene `tenantId` en BD.
- Un claim de un device no puede provisionar otro `deviceId` (firma incluye
  `deviceId` + consume por hash del raw ligado a esa fila).

---

## 6. Acceptance criteria

1. Con `CLAIM_STRICT=true` y `CLAIM_SECRET` ausente o con menos de 32
   caracteres, el proceso **falla al arrancar** (dev/test/prod).
2. Generate en strict exige `boundMac` persistido/normalizado y emite wire
   `v1.…` de ≤40 chars; firma y consume rechazan `null`/`''` como boundMac.
3. `POST /provision` en strict acepta solo v1 válido ligado a deviceId + MAC +
   expiry; rechaza legacy/v0.
4. Firma inválida, expirado, MAC incorrecta y device no autorizado → 401
   `TOKEN_INVALID` en strict (mismas forma externa).
5. Dos `POST /provision` concurrentes con el mismo claim: **exactamente uno**
   completa con credenciales; el otro falla; broker y password entregada
   coinciden para el ganador; **una** rotación efectiva.
6. Si rotate falla tras consume/reserva: 503; reintento con el mismo claim falla;
   generate nuevo código permite reprovisionar.
7. Compatible: legacy `RAW8`, v0 `RAW8.HEX16` y v1 funcionan con
   `CLAIM_STRICT=false` y secret válido; sin secret solo `RAW8`.
8. Firmware acepta pegar claim v1 (hasta 40 chars) y completa happy path sin
   cambios OTA/TLS.
9. Ningún secreto en logs de prueba ni en el diff del slice.
10. No hay migración Prisma salvo justificación explícita en el plan aprobado.
11. Alterar únicamente el case de caracteres de la firma Base64URL → rechazo
    (firma inválida).

---

## 7. Test matrix (mínima)

| # | Caso | Esperado |
|---|------|----------|
| T1 | Sin secret, strict=false: solo legacy RAW8 | 200 + creds |
| T2 | Compatible: secret + strict=false, legacy RAW8 | 200 + warn/audit |
| T2b | Compatible: v0 RAW8.HEX16 | 200 + warn/audit |
| T3 | Compatible: v1 HMAC válido | 200 |
| T4 | Strict: v1 válido + boundMac | 200 |
| T5 | Strict: firma inválida | 401 TOKEN_INVALID |
| T5b | **Strict/compatible: solo case de firma alterado** | 401 / rechazo (firma inválida) |
| T6 | Strict: claim expirado | 401 TOKEN_INVALID |
| T7 | Strict: MAC alterada / bound mismatch | 401 TOKEN_INVALID |
| T8 | Strict: device no autorizado | 401 TOKEN_INVALID |
| T9 | Strict: legacy / v0 | 401 TOKEN_INVALID |
| T10 | Replay tras consume | 401 TOKEN_INVALID |
| T11 | Concurrencia doble POST mismo claim | un 200 + un rechazo; una rotate |
| T12 | Rotate falla tras reserva | 503; mismo claim no reutilizable |
| T13 | Payload malformado | 400 validación |
| T14 | Strict sin secret al boot | proceso no inicia |
| T15 | deviceId no inyectable desde body | identidad solo BD |
| T16 | Aislamiento tenant en generate | 403 cross-tenant |
| T17 | No filtración secretos en body/logs de test | asserts |
| T18 | Firmware buffer 40 + persist NVS | unit/smoke SoftAP |
| T19 | DTO no uppercases wire v1 completo | firma case-sensitive intacta |

---

## 8. Rollback

| Nivel | Acción |
|-------|--------|
| Config | `CLAIM_STRICT=false` + operadores en legacy/compatible |
| Código | Revert del PR F3A; snapshot `714cbd2` / S0 intactos |
| Claims emitidos v1 | Dejan de validarse tras rollback → generar códigos nuevos en v0 si compatible |
| Credenciales MQTT | Claims consumidos no se “deshacen”; rotar admin si quedó a medias |

No reescribir historia de `714cbd2`. Remediación de `mosquitto/passwd` permanece en S0.

---

## 9. Implementation order (después de aprobación humana)

1. Spec (este documento) — gobernanza.
2. Plan de implementación alineado a §5.3 (ya congelado).
3. Tests (matriz §7) en rojo.
4. Backend claim-token + provision + env fail-closed.
5. Firmware maxlength 40.
6. Smoke e2e + placa SoftAP con v1.
7. Docs de contrato (addendum v1) — sin OTA/frontend.

---

## 10. Open items for plan (non-blocking)

- Representación interna exacta de “reserva” (null hash vs flag) sin reactivar claim.
- Mensaje de warning/auditoría estable para RAW8/v0 en compatible.

Estos no reabren las decisiones congeladas en §5.

---

## 11. References

- `backend/docs/ONBOARDING_PROVISIONING_CONTRACT.txt`
- `backend/src/provision/provision.service.ts` (baseline F3 — race known)
- `backend/src/provision/claim-token.utils.ts` (baseline v0)
- `AGENTS.md`
- Remediación credenciales locales: `chore/remove-local-mosquitto-passwd`
