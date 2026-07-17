# Implementation Plan: 021-stop-command-idempotency

**Branch**: `021-stop-command-idempotency`
**Base**: `97082cb`
**Spec**: [spec.md](./spec.md) — **IMPLEMENTATION_COMPLETE — PHYSICAL_SMOKE_PENDING**
**Governance commit**: `3c0a2fb`

## Goal

Hacer STOP fail-safe e idempotente en confirmaciones: siempre aborta/reset; solo emite confirmación IDLE/`Proceso detenido` en transición real; UI evita doble envío con `stopPending` (IDLE fresco del mismo device o timeout UX 5 s).

## Non-goals

- QoS/ACK de comandos, OTA, F4/lifecycle/credenciales, provisioning
- Cambiar E-stop (comportamiento, alarmas, confirmaciones)
- Interlocks físicos / rediseño de bomba
- Ampliar backend salvo regresión **si** se toca la ruta de comandos (default: no tocarla)

## Current baseline (evidence)

- Firmware `handleCommand("STOP")` siempre: `fsm.abort()` + `safety.reset()` + `publishEvent("IDLE")` + log — incluso en IDLE.
- UI `CommandPanel`: botón Detener se rehabilita al terminar el fetch (`loading`), antes de confirmar IDLE por telemetría/evento.
- Backend publica comando con `retain: false`, QoS default 0; no deduplica STOP.
- Tests: Unity native en firmware; Vitest en frontend (`vitest`); no hay test de `CommandPanel` aún.

## Design (implementable)

### Firmware

En el handler STOP:

1. Capturar `prev = fsm.state()`.
2. Siempre `fsm.abort()` + `safety.reset()` (FR-001/002).
3. Si `prev != IDLE`: `publishEvent("IDLE")` + log “Proceso detenido” (FR-003).
4. Si `prev == IDLE`: no evento ni log de transición (FR-004); seguridad ya reaplicada.

Para pruebas native sin arrastrar MQTT/WiFi: extraer helper puro testable, p.ej.:

```text
struct StopOutcome { bool transitionedToIdle; };
StopOutcome applyStop(ReactorState prev); // decide si emitir confirmación
```

`abort()`/`safety.reset()` se invocan siempre desde el handler; el helper solo gobierna confirmación. Alternativa: helper que orquesta abort+decisión si se puede stubear heater/pump en native.

E-stop: **sin cambios**.

### UI

En `CommandPanel`:

- Estado `stopPending` (bool) + ref de deviceId asociado.
- Tras envío STOP exitoso → `stopPending=true`, timer 5 s.
- Deshabilitar Detener mientras `stopPending || loading || isIdle`.
- Liberar `stopPending` solo si `reactorState` pasa a IDLE **después** de iniciar pending y `deviceId` coincide (FR-008). Telemetría IDLE stale previa no cuenta (p.ej. marcar `pendingEpoch` / ignorar valor actual al armar pending).
- Timeout 5 s: warning toast + liberar reintento (UX only; no implica paro físico).
- Fallo de envío: liberar inmediato.
- Cleanup `clearTimeout` / cancelar updates en unmount.
- E-stop: no bloqueado por `stopPending`.

### Backend

Default: **cero cambios**.
Solo si un commit toca `reactor.controller` / publish de comandos: añadir regresión “STOP se publica sin rechazo/dedupe”.

## Commit sequence (test → fix)

| # | Commit | Scope | Verificación |
|---|--------|-------|--------------|
| C0 | `docs: approve 021 stop command idempotency spec` | Solo specs | Hecho (`3c0a2fb`) |
| C1 | `docs: plan 021 stop command idempotency` | `plan.md` + `tasks.md` | Este plan |
| C2 | `test(firmware): cover STOP active and idle confirmation` | `firmware/test/test_stop_command/` | Hecho (`f2ebae2`), rojo esperado |
| C3 | `fix(firmware): make STOP confirmation transition-only` | Helper + `main.cpp` STOP | Hecho (`f04bbc0`), tests PASS |
| C4 | `test(ui): cover stopPending double-click and timeout` | Tests UI + harness aprobado | Hecho (`c3eed6b`), rojo esperado |
| C5 | `fix(ui): gate Detener until IDLE or timeout` | `CommandPanel` | Hecho (`1cdb786`), tests PASS |
| C6 | Backend solo condicional si se toca | Regresión STOP sin dedupe/rechazo | Omitido: backend no cambió |

### Reglas de ejecución

1. **Test → fix**: C2 y C4 pueden quedar rojos. C3 y C5 deben volverlos verdes y ejecutar la regresión relevante del mismo dominio (firmware native / UI scoped).
2. **Harness UI**: si Vitest o el harness necesario para montar/interactuar con `CommandPanel` no existen o no alcanzan, **detenerse y reportarlo**. No instalar un framework nuevo ni ampliar tooling sin revisión humana.
3. No mezclar firmware y UI en el mismo commit de producto. No push sin orden humana.

## Test mapping (mandatory)

### Firmware native

- STOP desde estado activo → abort/reset + **1** confirmación.
- 10× STOP en IDLE → seguridad reaplicada (abort/reset modelado) + **0** confirmaciones adicionales.

### UI (Vitest + fake timers)

- Doble clic → 1 `sendCommand('stop')`.
- IDLE mismo device post-pending → libera.
- IDLE stale / otro device → no libera.
- Avance 5 s → libera + warning.
- Fallo envío → libera inmediato.
- Unmount → sin timers/state updates colgados.

### Backend

- Sin cambio de ruta → no hay test nuevo obligatorio.
- Si se toca ruta → regresión: no dedupe/rechazo de STOP.

## Risks

- Extraer demasiado de `main.cpp` arrastra dependencias no native → mantener helper mínimo.
- UI: confundir `COMPLETE` con IDLE para habilitar Detener (hoy `isIdle` incluye COMPLETE); pending solo se libera con IDLE real post-STOP, no con COMPLETE.
- Timeout 5 s no debe presentarse como “paro confirmado”.

## Completion status

- C2–C5 implementados y validados automáticamente.
- C6 omitido correctamente porque backend no cambió.
- Frontend 22/22 PASS; firmware STOP 3/3 PASS; safety 4/4 PASS; build dev SUCCESS.
- Estado: `IMPLEMENTATION_COMPLETE — PHYSICAL_SMOKE_PENDING`.
- Pendiente antes de `DONE`: smoke físico botón → placa.
