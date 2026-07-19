# T049 — MQTT pump durante OTA (revisión)

**Estado:** aprobado · T049 `[x]` · commit local pendiente de registro en esta nota tras `git commit`  
**Gate:** T044, T048 · OK humano 2026-07-19  
**Alcance:** firmware OTA session + pump ingress + eligibility primary reason piloto · **sin** 021 / 026 / backend Prisma / ACL MQTT

---

## 1. Por qué no es un ajuste menor de T048

T048 = política `AllowCommissioningWhenOtherwiseIdle`.  
T049 = concurrencia MQTT mid-OTA (`pumpMqtt` + sesión + ingress restringido). Slice productivo distinto.

---

## 2. Diff crítico (implementación)

### 2.1 `OtaSessionGate` — adquisición / liberación

```cpp
// handleTrigger — tras validaciones; ANTES de downloading/downloadAndApply:
if (!_otaSession.tryEnter()) {
    publishStatus(fields.updateId, "skipped", "ota_in_progress");
    return;
}
{
    ota_session::ScopedEnter hold(_otaSession);  // exit() en TODOS los retornos del scope
    publishStatus(fields.updateId, "downloading");
    const bool ok = downloadAndApply(...);  // skip/error → return false; hold libera
    ...
}
```

| Garantía | Cómo |
|----------|------|
| Adquisición antes de iniciar descarga | `tryEnter()` inmediatamente antes de `downloading` + `downloadAndApply` |
| Liberación en skip/error/ok | `ScopedEnter` destructor → `exit()` siempre al salir del bloque |
| 2º trigger no inicia descarga | `inProgress()` al inicio de `handleTrigger` → `skipped`/`ota_in_progress` **sin** `tryEnter` del 2º |
| 2º trigger no altera sesión activa | `tryEnter()` del 2º retorna `false` y **no** llama `exit()` |

Defensa en profundidad adicional (§2.2): el 2º `ota/trigger` **ni siquiera** llega a `handleTrigger` durante `pumpMqtt`.

### 2.2 `pumpMqtt` — sin handler OTA recursivo / sin 2× `Update.begin`

```cpp
void OtaManager::pumpMqtt() {
    if (_mqtt == nullptr) return;
    _mqtt->setOtaPumpIngress(true);   // callback: solo command
    _mqtt->loop();
    _mqtt->setOtaPumpIngress(false);
}
```

En `MqttManager::mqttCallback`, si `_otaPumpIngress`:

- **command** → `handleCommand` (START/STOP)
- **config / credentials / ota/trigger** → log + `return` (no `handleConfig` / no `handleOta`)

| Riesgo | Mitigación |
|--------|------------|
| Reentrar `handleTrigger` / 2ª descarga | OTA ignorada en pump + gate de sesión |
| Dos `Update.begin` | `Update.begin` solo tras `passEligibilityGateOrSkip`; pump no toca `Update.*` |
| Config mid-OTA muta `sensorMode` → elegibilidad | Config **restringida** durante pump |

Política pura (native): `OtaMqttPumpIngress.h` → `allowDuringOtaPump(Command)==true`; resto `false`.

### 2.3 Qué mensajes se procesan durante descarga

| Topic | ¿Pump mid-OTA? | Justificación |
|-------|----------------|---------------|
| `…/command` (START/STOP) | **Sí** | TOCTOU: FSM/actuadores deben actualizarse antes del gate pre-`Update.begin` |
| `…/config` | **No** | Evita cambiar `sensorMode`/params que alteren elegibilidad mid-session |
| `…/credentials` | **No** | No rotar MQTT mid-flash |
| `…/ota/trigger` | **No** | Evita reentrada OTA; mensaje queda para el loop principal post-sesión (o se pierde si solo había un retain/no-queue — fail-closed preferible a segunda descarga) |

El loop principal (`mqtt.loop()` fuera de OTA) sigue aceptando config/credentials/ota con normalidad.

### 2.4 START/STOP + revalidación pre-`Update.begin`

En `otaFinishDownload`:

1. Ventana ~1.5 s: `pumpMqtt()` (commands-only) → START puede pasar FSM a PRECHECK.
2. **Inmediatamente después:** `passEligibilityGateOrSkip(updateId)` lee FSM/heater/pump **actualizados**.
3. Solo si Idle → `Update.begin`. Si Active → `skipped` + detail, `http.end()`, **sin** begin.

Piloto + commissioning + PRECHECK → razón primaria `edge_state_active`.

---

## 3. Evidencia lab (separar caminos)

### 3.1 Camino permitido (NO es TOCTOU)

Deploy **1.0.5** con DUT idle; START API falló (mayúsculas); OTA completó → CONFIRMED / FW **1.0.5**.  
= path idle→OTA permitido bajo piloto.

### 3.2 TOCTOU PASS

Baseline **1.0.5** → candidato **1.0.6**: downloading → `[CMD] START` → `Gate local skip — detail=edge_state_active` → sin applying/reboot → FW **1.0.5** → `[CMD] STOP` → IDLE OFF ONLINE.

---

## 4. Checklist de revisión (evidencia explícita)

| # | Criterio | Evidencia |
|---|----------|-----------|
| 1 | Gate adquirido antes de descarga; liberado en skip/error | `tryEnter` + `ScopedEnter` en `handleTrigger`; native `test_scoped_enter_releases_on_skip_error_return`, `test_session_reset_after_error_allows_new_download` |
| 2 | 2º trigger no inicia descarga ni altera sesión | native `test_second_trigger_cannot_enter_or_alter_session`; callback ignora OtaTrigger en pump; `handleTrigger` early-return si `inProgress` |
| 3 | `pumpMqtt` no reinvoca handler OTA ni 2× begin | ingress commands-only; native `test_pump_drops_ota_trigger_*`, `test_no_double_update_begin_*` |
| 4 | Solo command durante pump; config justificada/restringida | `OtaMqttPumpIngress` + `MqttManager` branch; native `test_pump_allows_only_command`, `test_pump_drops_config_*` |
| 5 | START/STOP durante descarga; revalidación usa estado fresco pre-begin | lab §3.2; native `test_start_during_download_skips_before_update_begin` |
| 6 | STOP posterior + reset sesión | lab §3.2; native `test_stop_after_skip_restores_idle_and_session_reset` |
| 7 | Piloto: commissioning+proceso → `edge_state_active` primario | contrato §6; eligibility + local_revalidate native |
| 8 | Alcance sin 021/026 | `git diff --name-only` sin esos paths |
| 9 | Build/tests/check | §5 |
| 10 | T049 `[x]` + commit local (sin push) | OK humano 2026-07-19 |

---

## 5. Validación local (agente)

Ejecutado tras refuerzo ingress commands-only:

| Check | Resultado |
|-------|-----------|
| `test_ota_eligibility` | 27/27 PASS |
| `test_ota_local_revalidate` | 15/15 PASS |
| `test_ota_session_gate` | **9/9 PASS** |
| `pio run -e lab_ota_sensorless` | SUCCESS |
| `git diff --check` | clean |
| Diff 021/026 | ninguno |

```bash
cd firmware
uvx --from platformio platformio test -e native -f test_ota_eligibility
uvx --from platformio platformio test -e native -f test_ota_local_revalidate
uvx --from platformio platformio test -e native -f test_ota_session_gate
export OTA_HTTPS_HOST_ALLOWLIST='192.168.0.15,localhost,127.0.0.1'
uvx --from platformio platformio run -e lab_ota_sensorless
cd .. && git diff --check -- firmware/src/ota firmware/src/mqtt firmware/test specs/023-robust-ota
```

---

## 6. Fuera de alcance

Backend/Prisma/ACL, 021 semantics, 026, Phase 5, push remoto.
