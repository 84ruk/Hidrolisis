/**
 * Tests unitarios para ConfigValidator::validate() (TEST-C)
 *
 * Cubre:
 *   - Configuración válida → ok=true
 *   - safetyTempMaxC supera límite físico → rejected
 *   - defaultPhMin debajo del límite del sensor → rejected
 *   - defaultPhMax supera límite del sensor → rejected
 *   - pumpMlPerStep supera volumen máximo → rejected
 *   - telemetryIntervalMs por debajo del mínimo → rejected
 *   - defaultTargetTempC >= defaultInactivationTempC → rejected (incoherencia lógica)
 *   - safetyTempMaxC <= defaultInactivationTempC + 5 → rejected (margen insuficiente)
 *   - defaultPhMin >= defaultPhMax → rejected (inversión de rango)
 *   - Múltiples violaciones → todos los campos en rejectedFields
 *   - rejectedFields vacío cuando todo es válido
 */

#include <unity.h>
#include "../../src/config/ConfigValidator.h"

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Retorna una config válida con valores razonables. */
static RuntimeConfig validConfig() {
    RuntimeConfig c;
    c.safetyTempMaxC          = 95.0f;  // < FIRMWARE_SAFE_TEMP_MAX_C (105)
    c.defaultPhMin            = 4.0f;   // > FIRMWARE_SAFE_PH_MIN (0.5)
    c.defaultPhMax            = 6.0f;   // < FIRMWARE_SAFE_PH_MAX (13.5)
    c.pumpMlPerStep           = 0.125f; // < FIRMWARE_SAFE_PUMP_ML_MAX (5.0)
    c.telemetryIntervalMs     = 10000;  // >= FIRMWARE_SAFE_TELEMETRY_MIN_MS (1000)
    c.defaultTargetTempC      = 55.0f;  // < defaultInactivationTempC
    c.defaultInactivationTempC = 85.0f; // safetyTempMaxC (95) > 85 + 5 = 90 ✓
    c.defaultPhMin            = 4.5f;   // < defaultPhMax
    return c;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

void test_valid_config_passes() {
    auto result = ConfigValidator::validate(validConfig());
    TEST_ASSERT_TRUE(result.ok);
    TEST_ASSERT_TRUE(result.rejectedFields.isEmpty());
}

void test_safety_temp_exceeds_hardware_limit() {
    auto c = validConfig();
    c.safetyTempMaxC = FIRMWARE_SAFE_TEMP_MAX_C + 1.0f;  // 106°C > 105°C
    // Recalibrar para que no falle también la coherencia lógica
    c.defaultInactivationTempC = 80.0f;  // 106 > 80 + 5 = 85 ✓
    c.defaultTargetTempC       = 60.0f;  // < 80 ✓

    auto result = ConfigValidator::validate(c);
    TEST_ASSERT_FALSE(result.ok);
    TEST_ASSERT_TRUE(result.rejectedFields.contains("safetyTempMaxC"));
}

void test_ph_min_below_sensor_limit() {
    auto c = validConfig();
    c.defaultPhMin = FIRMWARE_SAFE_PH_MIN - 0.1f;  // 0.4 < 0.5

    auto result = ConfigValidator::validate(c);
    TEST_ASSERT_FALSE(result.ok);
    TEST_ASSERT_TRUE(result.rejectedFields.contains("defaultPhMin"));
}

void test_ph_max_exceeds_sensor_limit() {
    auto c = validConfig();
    c.defaultPhMax = FIRMWARE_SAFE_PH_MAX + 0.1f;  // 13.6 > 13.5

    auto result = ConfigValidator::validate(c);
    TEST_ASSERT_FALSE(result.ok);
    TEST_ASSERT_TRUE(result.rejectedFields.contains("defaultPhMax"));
}

void test_pump_ml_exceeds_max() {
    auto c = validConfig();
    c.pumpMlPerStep = FIRMWARE_SAFE_PUMP_ML_MAX + 0.1f;  // 5.1 > 5.0

    auto result = ConfigValidator::validate(c);
    TEST_ASSERT_FALSE(result.ok);
    TEST_ASSERT_TRUE(result.rejectedFields.contains("pumpMlPerStep"));
}

void test_telemetry_interval_too_fast() {
    auto c = validConfig();
    c.telemetryIntervalMs = FIRMWARE_SAFE_TELEMETRY_MIN_MS - 1;  // 999 < 1000

    auto result = ConfigValidator::validate(c);
    TEST_ASSERT_FALSE(result.ok);
    TEST_ASSERT_TRUE(result.rejectedFields.contains("telemetryIntervalMs"));
}

void test_target_temp_at_or_above_inactivation() {
    auto c = validConfig();
    c.defaultTargetTempC      = 85.0f;
    c.defaultInactivationTempC = 85.0f;  // igual → inválido
    c.safetyTempMaxC           = 95.0f;  // > 85 + 5 = 90 ✓

    auto result = ConfigValidator::validate(c);
    TEST_ASSERT_FALSE(result.ok);
    TEST_ASSERT_TRUE(result.rejectedFields.contains("defaultTargetTempC"));
    TEST_ASSERT_TRUE(result.rejectedFields.contains("defaultInactivationTempC"));
}

void test_target_temp_above_inactivation_is_rejected() {
    auto c = validConfig();
    c.defaultTargetTempC      = 90.0f;
    c.defaultInactivationTempC = 85.0f;  // targetTemp > inactivationTemp → inválido
    c.safetyTempMaxC           = 95.0f;  // > 85 + 5 = 90 ✓

    auto result = ConfigValidator::validate(c);
    TEST_ASSERT_FALSE(result.ok);
    TEST_ASSERT_TRUE(result.rejectedFields.contains("defaultTargetTempC"));
}

void test_safety_temp_insufficient_margin_above_inactivation() {
    auto c = validConfig();
    c.defaultInactivationTempC = 85.0f;
    c.safetyTempMaxC           = 89.0f;  // 89 <= 85 + 5 = 90 → margen insuficiente
    c.defaultTargetTempC       = 55.0f;

    auto result = ConfigValidator::validate(c);
    TEST_ASSERT_FALSE(result.ok);
    TEST_ASSERT_TRUE(result.rejectedFields.contains("safetyTempMaxC"));
}

void test_ph_range_inverted() {
    auto c = validConfig();
    c.defaultPhMin = 7.0f;
    c.defaultPhMax = 5.0f;  // min > max → inválido

    auto result = ConfigValidator::validate(c);
    TEST_ASSERT_FALSE(result.ok);
    TEST_ASSERT_TRUE(result.rejectedFields.contains("defaultPhMin"));
    TEST_ASSERT_TRUE(result.rejectedFields.contains("defaultPhMax"));
}

void test_ph_range_equal_is_rejected() {
    auto c = validConfig();
    c.defaultPhMin = 5.0f;
    c.defaultPhMax = 5.0f;  // igual → inválido

    auto result = ConfigValidator::validate(c);
    TEST_ASSERT_FALSE(result.ok);
    TEST_ASSERT_TRUE(result.rejectedFields.contains("defaultPhMin"));
    TEST_ASSERT_TRUE(result.rejectedFields.contains("defaultPhMax"));
}

void test_multiple_violations_all_fields_reported() {
    RuntimeConfig c;
    // Violar varios campos a la vez
    c.safetyTempMaxC           = 200.0f;  // supera límite físico
    c.defaultPhMin             = 0.0f;    // debajo de sensor
    c.defaultPhMax             = 14.0f;   // supera sensor
    c.pumpMlPerStep            = 10.0f;   // supera máximo
    c.telemetryIntervalMs      = 100;     // demasiado rápido
    c.defaultTargetTempC       = 90.0f;
    c.defaultInactivationTempC = 85.0f;   // target > inactivation

    auto result = ConfigValidator::validate(c);
    TEST_ASSERT_FALSE(result.ok);

    // Todos los campos problemáticos deben aparecer
    TEST_ASSERT_TRUE(result.rejectedFields.contains("safetyTempMaxC"));
    TEST_ASSERT_TRUE(result.rejectedFields.contains("defaultPhMin"));
    TEST_ASSERT_TRUE(result.rejectedFields.contains("defaultPhMax"));
    TEST_ASSERT_TRUE(result.rejectedFields.contains("pumpMlPerStep"));
    TEST_ASSERT_TRUE(result.rejectedFields.contains("telemetryIntervalMs"));
    TEST_ASSERT_TRUE(result.rejectedFields.contains("defaultTargetTempC"));
}

void test_boundary_values_at_exact_limits_pass() {
    RuntimeConfig c;
    c.safetyTempMaxC           = FIRMWARE_SAFE_TEMP_MAX_C;       // exacto → permitido
    c.defaultPhMin             = FIRMWARE_SAFE_PH_MIN;           // exacto → permitido
    c.defaultPhMax             = FIRMWARE_SAFE_PH_MAX;           // exacto → permitido
    c.pumpMlPerStep            = FIRMWARE_SAFE_PUMP_ML_MAX;      // exacto → permitido
    c.telemetryIntervalMs      = FIRMWARE_SAFE_TELEMETRY_MIN_MS; // exacto → permitido
    c.defaultTargetTempC       = 50.0f;
    c.defaultInactivationTempC = 80.0f;
    // safetyTempMaxC (105) > 80 + 5 = 85 ✓
    // phMin (0.5) < phMax (13.5) ✓
    // targetTemp (50) < inactivation (80) ✓

    auto result = ConfigValidator::validate(c);
    TEST_ASSERT_TRUE(result.ok);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

_SerialStub Serial;  // definición del stub global

int main() {
    UNITY_BEGIN();

    RUN_TEST(test_valid_config_passes);
    RUN_TEST(test_safety_temp_exceeds_hardware_limit);
    RUN_TEST(test_ph_min_below_sensor_limit);
    RUN_TEST(test_ph_max_exceeds_sensor_limit);
    RUN_TEST(test_pump_ml_exceeds_max);
    RUN_TEST(test_telemetry_interval_too_fast);
    RUN_TEST(test_target_temp_at_or_above_inactivation);
    RUN_TEST(test_target_temp_above_inactivation_is_rejected);
    RUN_TEST(test_safety_temp_insufficient_margin_above_inactivation);
    RUN_TEST(test_ph_range_inverted);
    RUN_TEST(test_ph_range_equal_is_rejected);
    RUN_TEST(test_multiple_violations_all_fields_reported);
    RUN_TEST(test_boundary_values_at_exact_limits_pass);

    return UNITY_END();
}
