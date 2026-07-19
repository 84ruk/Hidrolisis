# Decisión T014 — Snapshot de elegibilidad OTA (`otaEligibility`)

**Feature:** `023-robust-ota`  
**Task:** T014  
**Estado:** aprobado (documental) — 2026-07-19  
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

---

## 2. Fuente autoritativa

| Rol | Responsabilidad |
|-----|-----------------|
| **Edge (firmware)** | **Fuente del estado** `otaEligibility` (y señales locales usadas para derivarlo). |
| **Backend** | **Conserva** el último snapshot recibido y **evalúa frescura** con `receivedAt` **server-side** (hora del backend al recibir el mensaje). |

Prohibido:

- Usar el RTC del ESP32 como reloj de frescura en el backend.
- Tratar `sensorMode` / commissioning como “gate de movimiento” (puede ser **bloqueo adicional**, no sustituto de `otaEligibility`).
- Introducir en este slice un campo inventado tipo `Device.agitatorIntentActive` sin diseño; la razón `agitator_intent_active` es un **código de rechazo estable** cuando el edge/snapshot lo indique, no una orden de escritura.

---

## 3. Frescura (backend)

- Umbral: **≤ 90 segundos** desde `receivedAt` del snapshot de elegibilidad.
- Condiciones que obligan **`gate_skipped`** (sin publicar trigger OTA / sin flash):

  - ausencia de snapshot;
  - snapshot **más antiguo** que 90 s (`edge_snapshot_stale`);
  - `otaEligibility = unknown`;
  - `otaEligibility = active`.

Solo **`idle` + fresco (≤ 90 s)** puede pasar el gate de elegibilidad en backend.

---

## 4. Revalidación en el edge

Antes de `Update.begin`, el firmware **MUST** revalidar localmente la elegibilidad.

Si el estado local ya no es idle (o es unknown), el dispositivo **MUST** abortar con skip fail-closed (**sin flash**), aunque el backend haya enviado el trigger.

---

## 5. Razones estables de rechazo

Códigos de razón (strings estables para status/audit; no secretos):

| Razón | Uso típico |
|-------|------------|
| `edge_state_active` | Snapshot o revalidación local = `active`. |
| `edge_state_unknown` | Snapshot o revalidación local = `unknown`. |
| `edge_snapshot_stale` | `now_server - receivedAt > 90 s` (o sin snapshot usable). |
| `commissioning_active` | Bloqueo adicional por modo commissioning / `sensorMode` cuando aplique. |
| `agitator_intent_active` | Intención de agitación activa reportada/inferida en el snapshot (solo lectura). |

Backend y edge MUST preferir estas razones en `gate_skipped` / `GATE_SKIPPED` / detail equivalente.

---

## 6. Límites explícitos (no alcance)

Esta decisión autoriza **solo lectura y evaluación** de estados de elegibilidad.

**MUST NOT** en T014 / gates 023 derivados de esta decisión:

- editar lógica Modbus / 026;
- cambiar el path de comandos 021 (STOP heater-pump);
- emitir órdenes al agitador o setpoints;
- inventar telemetría falsa para forzar `idle`.

---

## 7. Relación con T040–T045

T040 (autorizar slice gates idle/fresco) **requiere** este documento como gate de decisión. La implementación (tests + enforce) es T041–T045 y queda fuera de este artefacto.
