# Feature Specification: Parada idempotente con confirmación

**Feature Branch**: `021-stop-command-idempotency`

**Created**: 2026-07-16

**Status**: IMPLEMENTATION_COMPLETE — PHYSICAL_SMOKE_PENDING

**Input**: Mantener STOP siempre aceptable y fail-safe, evitar confirmaciones duplicadas cuando el reactor ya está detenido y mantener el control de parada bloqueado hasta confirmar IDLE, sin impedir un reintento seguro si no llega confirmación.

## User Scenarios & Testing

### User Story 1 - Parada segura e idempotente (Priority: P1)

Como operador, quiero poder solicitar STOP en cualquier estado para llevar o mantener el reactor en condición segura, sin que solicitudes repetidas generen transiciones ni confirmaciones falsas.

**Why this priority**: La parada segura tiene prioridad operativa sobre la reducción de ruido o cualquier mejora visual.

**Independent Test**: Puede validarse enviando STOP durante un proceso activo y repitiéndolo una vez confirmado IDLE, comprobando actuadores, estado y confirmaciones.

**Acceptance Scenarios**:

1. **Given** un proceso activo, **When** llega STOP, **Then** el sistema aplica las acciones de parada, pasa a IDLE y emite una única confirmación de la transición.
2. **Given** el reactor ya está en IDLE, **When** llega uno o varios STOP, **Then** vuelve a aplicar las acciones de seguridad sin emitir nuevas transiciones ni confirmaciones de “proceso detenido”.
3. **Given** el reactor está en cualquier estado, **When** llega STOP, **Then** la solicitud nunca se rechaza por el estado actual.

---

### User Story 2 - Evitar envíos accidentales repetidos (Priority: P2)

Como operador del panel, quiero que el control Detener indique que una parada está pendiente hasta recibir IDLE, para no enviar solicitudes duplicadas por clics repetidos.

**Why this priority**: Reduce ruido operativo y auditorías duplicadas sin debilitar la capacidad de parada.

**Independent Test**: Puede validarse solicitando STOP desde un estado activo e intentando pulsar nuevamente antes y después de la confirmación IDLE.

**Acceptance Scenarios**:

1. **Given** un reactor activo, **When** el operador solicita STOP y el envío es aceptado, **Then** el control queda temporalmente pendiente y no permite otro clic mientras se espera IDLE.
2. **Given** una parada pendiente, **When** se confirma IDLE, **Then** el control deja de estar pendiente y permanece deshabilitado porque el reactor ya está detenido.
3. **Given** una parada pendiente sin confirmación, **When** vence el plazo de espera, **Then** el operador recibe una advertencia y puede volver a solicitar STOP.
4. **Given** que el envío de STOP falla, **When** se informa el error, **Then** el control se habilita de nuevo inmediatamente para permitir el reintento.

---

### User Story 3 - Preservar parada de emergencia (Priority: P3)

Como operador, quiero que la parada de emergencia siga disponible aunque exista una parada normal pendiente.

**Why this priority**: El control normal de duplicados no debe bloquear una acción de mayor criticidad.

**Independent Test**: Puede validarse dejando STOP pendiente y comprobando que la acción de emergencia conserva su flujo actual.

**Acceptance Scenarios**:

1. **Given** una parada normal pendiente, **When** el operador necesita una parada de emergencia, **Then** puede iniciarla sin esperar la confirmación de STOP.
2. **Given** este cambio desplegado, **When** se usa la parada de emergencia, **Then** conserva sus confirmaciones y alarmas actuales.

### Edge Cases

- STOP recibido cuando el reactor está en COMPLETE debe llevarlo a IDLE y confirmar la transición una sola vez.
- Varias solicitudes STOP ya en tránsito pueden llegar antes de que se procese la primera; solo la primera transición real debe confirmarse.
- La confirmación IDLE puede perderse o demorarse; el panel no debe bloquear permanentemente nuevos intentos.
- La vista puede cambiar de dispositivo mientras existe una parada pendiente; el estado pendiente no debe aplicarse al dispositivo equivocado.
- La conexión puede caer después de aceptar la solicitud pero antes de confirmar IDLE.

## Mandatory Tests

### Firmware native

- STOP durante un proceso activo debe reaplicar las acciones de seguridad, llevar el reactor a IDLE y producir una única confirmación de la transición.
- Diez STOP consecutivos en IDLE deben reaplicar las acciones de seguridad en cada solicitud y producir cero confirmaciones adicionales.

### UI

- Un doble clic en Detener debe producir como máximo un envío normal.
- Solo un IDLE del mismo dispositivo recibido después de iniciar la espera de parada debe liberar el estado pendiente.
- Con temporizadores controlados, la ausencia de confirmación debe liberar el reintento exactamente al alcanzar el límite de 5 segundos y mostrar una advertencia.
- Un fallo de envío debe liberar el reintento inmediatamente.
- Desmontar la vista durante una parada pendiente no debe dejar temporizadores activos ni actualizaciones de estado posteriores.

### Backend

- Este slice no requiere cambios de backend.
- Si se modifica la ruta de comandos del backend, una prueba de regresión debe demostrar que no deduplica ni rechaza STOP.

## Requirements

### Functional Requirements

- **FR-001**: El sistema MUST aceptar STOP sin depender del estado actual del reactor.
- **FR-002**: Cada STOP MUST volver a aplicar las acciones que mantienen los actuadores en condición segura.
- **FR-003**: Solo una transición real desde un estado distinto de IDLE hacia IDLE MUST producir la confirmación normal de “proceso detenido”.
- **FR-004**: Un STOP recibido en IDLE MUST NOT generar una transición ni una confirmación de proceso adicional.
- **FR-005**: Tras aceptar un envío STOP, el panel MUST impedir clics normales duplicados mientras espera confirmación IDLE.
- **FR-006**: La espera de confirmación MUST tener un límite máximo de 5 segundos; al vencer, el panel MUST advertir al operador y permitir reintento.
- **FR-007**: Un fallo al enviar STOP MUST permitir reintento inmediato.
- **FR-008**: La confirmación IDLE MUST resolver únicamente la parada pendiente del mismo dispositivo cuando haya sido recibida después de iniciar `stopPending`; una lectura previa o stale MUST NOT liberar el control.
- **FR-009**: La acción de parada de emergencia MUST permanecer disponible durante una parada normal pendiente.
- **FR-010**: El comportamiento, las alarmas y las confirmaciones de parada de emergencia MUST permanecer sin cambios.
- **FR-011**: Este slice MUST NOT cambiar contratos generales de comandos, calidad de servicio, persistencia, credenciales, provisioning, lifecycle ni OTA.

## Success Criteria

### Measurable Outcomes

- **SC-001**: En 100% de las pruebas, STOP desde un proceso activo deja el reactor en IDLE y los actuadores en condición segura.
- **SC-002**: Diez STOP consecutivos recibidos después de confirmar IDLE producen cero confirmaciones adicionales de transición.
- **SC-003**: Los clics repetidos durante los primeros 5 segundos de una parada pendiente producen como máximo una solicitud normal desde esa vista.
- **SC-004**: En 100% de las pruebas sin confirmación IDLE, el operador recupera la posibilidad de reintentar en no más de 5 segundos.
- **SC-005**: La parada de emergencia permanece disponible y conserva el 100% de su comportamiento previo durante una parada normal pendiente.

## Assumptions

- La respuesta de envío indica aceptación para publicación, no confirma ejecución física.
- IDLE llega por el flujo de estado existente y puede demorarse o perderse.
- El plazo de 5 segundos es exclusivamente un mecanismo de UX y reintento; no confirma paro físico ni sustituye ACK, QoS robusto o interlocks.
- La reducción de duplicados aplica a confirmaciones de transición; los controles de seguridad se ejecutan en cada STOP.
- ACK de comandos, cambios generales de QoS, interlocks físicos, rediseño de la bomba, F4 y OTA quedan fuera de alcance.

## Delivery & Validation Evidence

### Delivered behavior

- Firmware siempre ejecuta abort/reset para STOP y solo confirma/loguea IDLE cuando el estado previo era activo.
- UI bloquea envíos STOP duplicados desde el primer intento, acepta únicamente IDLE fresco del mismo device y libera reintento tras 5 segundos sin declarar paro físico.
- Fallo de envío libera el control inmediatamente; timers se limpian al resolver, cambiar de device o desmontar.
- E-stop permanece disponible; backend, MQTT/QoS, provisioning, F4 y OTA no cambiaron.

### Automated evidence

- Frontend Vitest completo: 22/22 PASS (CommandPanel 7/7; mergeDevice 15/15).
- Firmware native `test_stop_command`: 3/3 PASS.
- Firmware native `test_safety_rules`: 4/4 PASS.
- Firmware build `dev`: SUCCESS.
- `git diff --check`: PASS; working tree limpio tras validación.

### Pending evidence

- Smoke físico botón → backend/MQTT → placa aún no ejecutado.
- Este estado no equivale a `DONE` ni confirma validación física del paro.
