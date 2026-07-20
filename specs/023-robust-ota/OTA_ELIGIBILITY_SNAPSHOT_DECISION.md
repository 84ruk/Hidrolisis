# Decisión T014 — Snapshot de elegibilidad OTA (`otaEligibility`)

**Feature:** `023-robust-ota`  
**Task:** T014 (+ congelación T040.2 — 2026-07-19)  
**Estado:** aprobado (documental) — matriz FSM/señales congelada en T040.2  
**Alcance:** solo decisión de producto/contrato. **No** implementa Modbus, 021, 026, ni órdenes al agitador.

---

## 1. Modelo

```text
otaEligibility ∈ { idle, active, unknown }
```

| Valor | Significado operativo |
|-------|------------------------|
| `idle` | El edge reporta que es elegible para OTA (sin movimiento/intención activa relevante). |
| `active` | El edge reporta actividad / no elegible. |
| `unknown` | El edge no puede afirmar idle ni active de forma confiable. |

### Contrato de razones

| `otaEligibility` | `otaEligibilityReasons` |
|------------------|-------------------------|
| `idle` | **Obligatorio** `[]` (vacío). |
| `active` | **Obligatorio** al menos una razón estable válida. |
| `unknown` | **Obligatorio** al menos una razón estable válida. |

---

## 2. Fuente autoritativa

| Rol | Responsabilidad |
|-----|-----------------|
| **Edge (firmware)** | **Fuente del estado** `otaEligibility` (y señales locales usadas para derivarlo). |
| **Backend** | **Conserva** el último snapshot **válido** recibido y **evalúa frescura** con `receivedAt` **server-side** (hora del backend al recibir el mensaje). |

Prohibido:

- Usar el RTC del ESP32 como reloj de frescura en el backend.
- Usar el string de `reactorStateStr()` para derivar elegibilidad; el cálculo **MUST** recibir el enum `ReactorState`.
- Introducir en este slice un campo inventado tipo `Device.agitatorIntentActive` como escritura; la razón `agitator_intent_active` es un **código de rechazo estable** solo cuando exista path real (ver §8).
- Inventar telemetría falsa para forzar `idle`.

`sensorMode` / commissioning **no** es gate de movimiento (no sustituye heater/pump/FSM). En la matriz congelada (§6), commissioning **sí** clasifica el ternario como `active` con razón `commissioning_active`.

---

## 3. Frescura y persistencia del snapshot (backend)

- Umbral: **≤ 90 segundos** desde `receivedAt` del snapshot de elegibilidad.
- Condiciones que obligan **`gate_skipped`** (sin publicar trigger OTA / sin flash):

  - ausencia de snapshot usable;
  - snapshot **más antiguo** que 90 s (`edge_snapshot_stale`);
  - `otaEligibility = unknown`;
  - `otaEligibility = active`.

Solo **`idle` + fresco (≤ 90 s) + `reasons == []`** puede pasar el gate de elegibilidad en backend.

### Invalidación fail-closed en heartbeat (T040.2)

Al procesar un heartbeat **más nuevo**:

| Payload de elegibilidad | `lastSeenAt` (presencia) | Snapshot OTA |
|-------------------------|--------------------------|--------------|
| `otaEligibility` válido (+ reasons coherentes con §1) | actualizar | guardar eligibility, reasons y `receivedAt = now` (servidor) |
| campo **ausente** o **inválido** | actualizar **igual** | **invalidar de inmediato** el snapshot OTA previo (clear eligibility / reasons / receivedAt) |

**MUST NOT** conservar un `idle` anterior como usable después de recibir un heartbeat nuevo sin snapshot válido. Firmware antiguo sin campos → cada HB invalida → gate fail-closed hasta que el edge publique snapshot.

---

## 4. Revalidación en el edge

Antes de `Update.begin`, el firmware **MUST** revalidar localmente la elegibilidad con la misma matriz (§6).

Si el estado local ya no es idle (o es unknown), el dispositivo **MUST** abortar con skip fail-closed (**sin flash**), aunque el backend haya enviado el trigger.

---

## 5. Razones estables de rechazo

Códigos de razón (strings estables para status/audit; no secretos):

| Razón | Uso típico |
|-------|------------|
| `edge_state_active` | Snapshot o revalidación local = `active` por FSM/heater/pump. |
| `edge_state_unknown` | Snapshot o revalidación local = `unknown`. |
| `edge_snapshot_stale` | `now_server - receivedAt > 90 s` (o sin snapshot usable). |
| `commissioning_active` | `sensorMode == Commissioning` (clasifica `active`; ver §6). |
| `agitator_intent_active` | Intención de agitación activa — **solo** cuando exista path real 026 (ver §8). |

Backend y edge MUST preferir estas razones en `gate_skipped` / `GATE_SKIPPED` / detail equivalente.

---

## 6. Matriz congelada de derivación (T040.2)

Señales de entrada (solo lectura):

- `ReactorState` (**enum**, nunca `reactorStateStr()`)
- `heaterOn` ← `Heater::isOn()`
- `pumpActive` ← `DosingPump::isActive()`
- `commissioning` ← `sensorMode == Commissioning`

### Condiciones → elegibilidad

| Condición local | `otaEligibility` | Razones |
|-----------------|------------------|---------|
| Runtime no inicializado, señal no legible o enum `ReactorState` desconocido | `unknown` | `["edge_state_unknown"]` |
| `IDLE` o `COMPLETE`, heater OFF, pump inactiva y **sin** commissioning | `idle` | `[]` |
| `PRECHECK` | `active` | `["edge_state_active"]` |
| `PREHEAT`, `STABILIZE`, `REACTION`, `INACTIVATION` | `active` | `["edge_state_active"]` |
| Heater ON o pump activa, sin importar FSM | `active` | `["edge_state_active"]` |
| Commissioning + política **BlockCommissioning** (default: `dev` / `prod` / `lab_ota_signed`) | `active` | `["commissioning_active"]` — y **ambas** razones si también hay proceso/salida activa |
| Commissioning + **AllowCommissioningWhenOtherwiseIdle** (solo `lab_ota_sensorless` / `PILOT_SENSORLESS_OTA=1`) y FSM ∈ {IDLE, COMPLETE}, heater OFF, pump inactiva, runtime listo | `idle` | `[]` — `commissioning` sigue **true** (no se oculta) |
| Commissioning + Allow…Idle + PREHEAT / heater ON / pump activa | `active` | `["edge_state_active"]` (razón primaria del bloqueo; commissioning solo no impediría idle en este perfil) |
| Commissioning + Allow…Idle + runtime inválido / estado desconocido | nunca `idle` | fail-closed (`unknown`) |

### Notas normativas de la matriz

- **`COMPLETE`** se considera elegible **solo** cuando heater OFF, pump inactiva y (sin commissioning **o** política Allow…Idle). Si alguna señal no coincide, gana `active` (y razones correspondientes).
- **`PRECHECK` no es idle**: la receta ya fue iniciada (`ReactorFSM::begin` → `PRECHECK`) aunque aún no haya salida energizada.
- No existen `ERROR` / `FAULT` en el enum actual; un valor fuera del conjunto conocido → `unknown` + `edge_state_unknown`.
- **T048:** la excepción piloto **MUST NOT** configurarse por MQTT, backend ni NVS. Solo compile-time (`PILOT_SENSORLESS_OTA`). Heartbeat (T046) y gate local (T044) MUST usar la misma política vía `deriveFromSources`.

### Precedencia determinista

Evaluar en este orden (primera condición aplicable gana la clasificación base; razones se acumulan cuando aplique):

```text
1) Runtime no inicializado / señal no legible / ReactorState desconocido
     → unknown + edge_state_unknown
2) Commissioning + BlockCommissioning
     → active + commissioning_active
     (+ edge_state_active si heater ON, pump activa, o FSM proceso)
2b) Commissioning + AllowCommissioningWhenOtherwiseIdle + proceso/salida activa
     → active + edge_state_active
2c) Commissioning + Allow…Idle + otherwise idle → continuar (no early-return)
3) Heater ON o pump activa
     → active + edge_state_active
4) FSM ∈ {PRECHECK, PREHEAT, STABILIZE, REACTION, INACTIVATION}
     → active + edge_state_active
5) FSM ∈ {IDLE, COMPLETE} ∧ heater OFF ∧ pump inactiva
     → idle + []   (incluye commissioning bajo Allow…Idle)
```

Tras clasificar:

- si resultado `idle` → forzar `reasons = []` (descartar cualquier razón acumulada; inconsistencia = bug de implementación).
- si resultado `active` o `unknown` → exigir ≥1 razón de la tabla §5.

---

## 7. Límites explícitos (no alcance)

Esta decisión autoriza **solo lectura y evaluación** de estados de elegibilidad.

**MUST NOT** en T014 / gates 023 derivados de esta decisión:

- editar lógica Modbus / 026;
- cambiar el path de comandos 021 (STOP heater-pump);
- emitir órdenes al agitador o setpoints;
- inventar telemetría falsa para forzar `idle`.

---

## 8. Agitación (026) — diferido

Mientras 026 no tenga ejecución física / path no-cero, el edge **MUST NOT** emitir `agitator_intent_active`.

Al conectar el **primer** path no-cero de 026, la integración al proveedor de elegibilidad **MUST** ocurrir en el **mismo cambio** (lectura de intención → razón `agitator_intent_active` → `active` cuando aplique). No inventar el campo ni la razón antes de ese path.

---

## 9. Relación con T040–T045

| Task | Rol |
|------|-----|
| **T040** | Autorizar slice gates idle/fresco (OK humano; **no cerrado** hasta revisar T040.2). |
| **T040a** | Función pura de derivación + tests native (matriz §6). |
| **T041** | Tests backend del gate (sin renombrar; independiente de T040a). |
| **T042+** | Enforce backend / edge / post-update. |
| **T048** | Política piloto sensorless (`AllowCommissioningWhenOtherwiseIdle`) — solo `lab_ota_sensorless`. |
| **T049** | `pumpMqtt` mid-OTA + sesión no reentrante; en piloto, commissioning+proceso → razón primaria `edge_state_active`. |

T040 **requiere** este documento (incl. matriz T040.2) como gate de decisión.
