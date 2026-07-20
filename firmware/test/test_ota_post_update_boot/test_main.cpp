/**
 * 023 T045 — Post-update / reboot simulado: arranque seguro sin proceso.
 *
 * Representa estado fresco tras reinicio: nuevas instancias + config
 * persistible permitida (sensorMode / precheck), nunca START.
 * No afirma “limpiar intención de agitación” (aún no existe en 023).
 *
 * Contrato: specs/023-robust-ota/OTA_POST_UPDATE_NO_AUTO_RESUME_CONTRACT.md
 */
#include <unity.h>

#include "../../src/actuators/Heater.h"
#include "../../src/actuators/Heater.cpp"
#include "../../src/actuators/DosingPump.h"
#include "../../src/actuators/DosingPump.cpp"
#include "../../src/state_machine/ReactorFSM.h"
#include "../../src/state_machine/ReactorFSM.cpp"

_SerialStub Serial;

void setUp() { gpio_mock_reset(); }
void tearDown() {}

/**
 * Tras OTA/reboot: objetos nuevos, config NVS-like aplicada, begin de
 * actuadores — sin fsm.begin / START / on / pulse.
 */
void test_post_reboot_idle_outputs_off_without_start() {
  // Instancias nuevas = RAM limpia post-restart.
  Heater heater(static_cast<uint8_t>(HEATER_PIN));
  DosingPump pump(static_cast<uint8_t>(PUMP_STEP_PIN));
  ReactorFSM fsm(heater, pump);

  // Solo configuración persistible permitida (no arranca proceso).
  fsm.setSensorMode(SensorMode::Required);
  fsm.setPrecheckTicks(3);

  heater.begin();
  pump.begin();

  TEST_ASSERT_EQUAL_INT(static_cast<int>(ReactorState::IDLE),
                        static_cast<int>(fsm.state()));
  TEST_ASSERT_FALSE(heater.isOn());
  TEST_ASSERT_FALSE(pump.isActive());

  // Sin START: un tick de update no debe energizar salidas ni salir de IDLE.
  const bool stateChanged = fsm.update(/*tempC=*/25.0f, /*pH=*/7.0f,
                                       /*mqttConnected=*/false);
  TEST_ASSERT_FALSE(stateChanged);
  TEST_ASSERT_EQUAL_INT(static_cast<int>(ReactorState::IDLE),
                        static_cast<int>(fsm.state()));
  TEST_ASSERT_FALSE(heater.isOn());
  TEST_ASSERT_FALSE(pump.isActive());
}

void test_post_reboot_commissioning_config_still_idle_without_start() {
  Heater heater(static_cast<uint8_t>(HEATER_PIN));
  DosingPump pump(static_cast<uint8_t>(PUMP_STEP_PIN));
  ReactorFSM fsm(heater, pump);

  fsm.setSensorMode(SensorMode::Commissioning);
  fsm.setPrecheckTicks(3);
  heater.begin();
  pump.begin();

  TEST_ASSERT_EQUAL_INT(static_cast<int>(ReactorState::IDLE),
                        static_cast<int>(fsm.state()));
  TEST_ASSERT_EQUAL_INT(static_cast<int>(SensorMode::Commissioning),
                        static_cast<int>(fsm.sensorMode()));
  TEST_ASSERT_FALSE(heater.isOn());
  TEST_ASSERT_FALSE(pump.isActive());
}

int main(int argc, char** argv) {
  (void)argc;
  (void)argv;
  UNITY_BEGIN();
  RUN_TEST(test_post_reboot_idle_outputs_off_without_start);
  RUN_TEST(test_post_reboot_commissioning_config_still_idle_without_start);
  return UNITY_END();
}
