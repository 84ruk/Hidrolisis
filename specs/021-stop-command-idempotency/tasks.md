# Tasks: 021-stop-command-idempotency

**Spec**: [spec.md](./spec.md) — APPROVED
**Plan**: [plan.md](./plan.md)

## Phase 0 — Governance (done)

- [x] T001 Spec + checklist + status APPROVED
- [x] T002 Commit `3c0a2fb` docs: approve 021 stop command idempotency spec

## Phase 1 — Plan freeze

- [x] T003 Commit plan.md + tasks.md (`docs: plan 021 stop command idempotency`)
- [ ] T004 Revisión humana del plan / orden de implementar (orden: test → fix)

## Phase 2 — Firmware tests then fix (C2 → C3)

- [ ] T010 Native test: STOP activo → 1 confirmación + seguridad (rojo OK en C2)
- [ ] T011 Native test: 10× STOP en IDLE → 0 confirmaciones adicionales + seguridad reaplicada (rojo OK en C2)
- [ ] T012 Commit C2 `test(firmware): cover STOP active and idle confirmation`
- [ ] T013 Extraer helper de decisión de confirmación STOP (transición real vs IDLE)
- [ ] T014 Actualizar handler STOP en `firmware/src/main.cpp`: siempre abort+reset; confirmar solo si `prev != IDLE`
- [ ] T015 No modificar EMERGENCY_STOP
- [ ] T016 `pio test -e native -f test_stop_command` PASS (C3 vuelve verdes C2)
- [ ] T017 Commit C3 `fix(firmware): make STOP confirmation transition-only`

## Phase 3 — UI tests then fix (C4 → C5)

- [ ] T020 Verificar harness UI existente (Vitest + capacidad de montar/interactuar). Si falta: detener y reportar; no instalar framework nuevo sin revisión
- [ ] T021 Vitest: doble clic → 1 envío (rojo OK en C4)
- [ ] T022 Vitest: IDLE fresco mismo device libera; stale/otro device no (rojo OK en C4)
- [ ] T023 Vitest: fake timers 5 s + warning; fallo envío; unmount limpia timers (rojo OK en C4)
- [ ] T024 Commit C4 `test(ui): cover stopPending double-click and timeout`
- [ ] T025 `stopPending` + timer 5 s en `CommandPanel`
- [ ] T026 Liberar solo con IDLE del mismo `deviceId` **después** de armar pending (ignorar stale)
- [ ] T027 Fallo de envío → liberar inmediato; E-stop no bloqueado; cleanup on unmount
- [ ] T028 Tests UI PASS (C5 vuelve verdes C4)
- [ ] T029 Commit C5 `fix(ui): gate Detener until IDLE or timeout`

## Phase 4 — Backend (solo si necesario)

- [ ] T040 Default: no tocar backend
- [ ] T041 Si se tocó ruta de comandos: regresión “STOP no se dedupe/rechaza” + commit C6

## Phase 5 — Validation gate

- [ ] T050 `git diff --check` limpio
- [ ] T051 Confirmar fuera de alcance: QoS/ACK, OTA, F4, E-stop intacto
- [ ] T052 No push sin orden humana

## Dependency order

```text
T001-T002 → T003-T004 → (T010-T012 → T013-T017) → (T020-T024 → T025-T029) → T040/T041 → T050-T052
```

C2/C4 pueden quedar rojos. C3/C5 deben volverlos verdes.
Firmware y UI no deben mezclarse en el mismo commit de producto.
