# Contrato T045 — Post-update: no auto-resume (agitación / movimiento)

**Feature:** `023-robust-ota`  
**Task:** T045  
**Estado:** contrato documental + guardrail de arranque seguro  
**Fecha:** 2026-07-19  

**Alcance:** solo 023. **No** modifica 021, 026, Modbus, RS485, backend ni comandos productivos.

---

## 1. Estado actual en 023 (agitación)

En el firmware de la rama 023 **no existe**:

- intención de agitación;
- setpoint / RPM de agitador;
- comando MQTT de agitación;
- clave NVS ni campo de dispositivo `agitatorIntentActive` (ni equivalente).

Cualquier mención a `agitator_intent_active` en elegibilidad OTA es un **código de rechazo estable reservado** para cuando exista path real 026 (`OTA_ELIGIBILITY_SNAPSHOT_DECISION.md` §8). **MUST NOT** inventarse en 023.

---

## 2. Arranque post-OTA / post-reboot (comportamiento real)

Tras `Update.end` → `ESP.restart()` → `setup()`:

| Componente | Estado inicial observado |
|------------|--------------------------|
| SafeIoBootstrap | Fuerza heater + pump a OFF (GPIO compile-time) |
| Heater | `begin()` deja `_on = false` / OFF |
| DosingPump | `begin()` deja salida idle; `isActive() == false` |
| ReactorFSM | Default `_state = IDLE` hasta un `START` explícito (`fsm.begin`) |

La configuración NVS persistible (p. ej. `sensorMode`, `precheckTicks`, setpoints de **receta**) puede rehidratarse; **no** arranca proceso ni salidas por sí sola.

---

## 3. Prohibiciones 023

- **MUST NOT** crear bandera temporal `agitatorIntentActive`, NVS de intención, ni estado equivalente “para cumplir T045”.
- **MUST NOT** ampliar T045 a limpiar o inventar path de agitación.
- **MUST NOT** editar 026 / Modbus / RS485 / tacómetro / órdenes de agitación en este feature.

---

## 4. Deber de 026 (futuro)

Cuando 026 introduzca el **primer** path no-cero de agitación, **MUST** en el **mismo cambio**:

1. clear-on-boot / no-auto-resume de esa intención tras OTA o reboot;
2. pruebas que lo demuestren;
3. integración a elegibilidad OTA (`agitator_intent_active`) según T014 §8.

Hasta entonces, 023 **no** afirma haber “limpiado” intención de agitación en runtime: esa intención **no existe**.

---

## 5. Fuera de alcance de T045

Este contrato **no** afirma resolver un `START` MQTT **retained** de proceso (heater/pump / FSM). Ese riesgo de rehidratación de comando de proceso queda **fuera de T045** y **MUST NOT** ampliarse aquí (ver regresión 021 / comandos en tareas posteriores si aplica).

---

## 6. Evidencia de guardrail en 023

El guardrail comprobable hoy es el **arranque seguro sin salidas ni fase de proceso** (sin START):

- contrato: este documento;
- test native: `firmware/test/test_ota_post_update_boot/` (T045);
- alineado con SafeIo / `test_actuator_safe_begin` (B1b).

Relacionado: `spec.md` FR-008; CHK045; `plan.md` post-update.
