/**
 * 023-B1b — NvsConfig::load() tipado (corrupción ≠ defaults OK).
 */
#include <unity.h>
#include <Preferences.h>
#include "../../src/config/NvsConfig.h"
#include "../../src/config/NvsConfig.cpp"

_SerialStub Serial;

void setUp() { prefs_mock_reset(); }
void tearDown() {}

void test_empty_nvs_is_ok_defaults_documented() {
  const NvsLoadResult r = NvsConfig::load();
  TEST_ASSERT_EQUAL_INT(static_cast<int>(NvsLoadStatus::kOkDefaultsDocumented),
                        static_cast<int>(r.status));
  TEST_ASSERT_TRUE(r.okForHealth());
  TEST_ASSERT_EQUAL_UINT32(0, r.config.configVersion);
}

void test_saved_config_is_ok_loaded() {
  RuntimeConfig cfg;
  cfg.configVersion = 7;
  cfg.safetyTempMaxC = 90.0f;
  TEST_ASSERT_TRUE(NvsConfig::save(cfg));

  const NvsLoadResult r = NvsConfig::load();
  TEST_ASSERT_EQUAL_INT(static_cast<int>(NvsLoadStatus::kOkLoaded),
                        static_cast<int>(r.status));
  TEST_ASSERT_TRUE(r.okForHealth());
  TEST_ASSERT_EQUAL_UINT32(7, r.config.configVersion);
  TEST_ASSERT_FLOAT_WITHIN(0.01f, 90.0f, r.config.safetyTempMaxC);
}

void test_incomplete_write_is_corrupt_not_defaults_ok() {
  Preferences pending;
  pending.begin("rcfg_new", false);
  pending.putUInt("cfgVer", 3);
  pending.end();

  const NvsLoadResult r = NvsConfig::load();
  TEST_ASSERT_EQUAL_INT(static_cast<int>(NvsLoadStatus::kCorruptOrIncomplete),
                        static_cast<int>(r.status));
  TEST_ASSERT_FALSE(r.okForHealth());
}

void test_begin_failure_is_read_failed() {
  prefs_mock_fail_begin() = true;
  const NvsLoadResult r = NvsConfig::load();
  TEST_ASSERT_EQUAL_INT(static_cast<int>(NvsLoadStatus::kReadFailed),
                        static_cast<int>(r.status));
  TEST_ASSERT_FALSE(r.okForHealth());
}

int main(int argc, char** argv) {
  UNITY_BEGIN();
  RUN_TEST(test_empty_nvs_is_ok_defaults_documented);
  RUN_TEST(test_saved_config_is_ok_loaded);
  RUN_TEST(test_incomplete_write_is_corrupt_not_defaults_ok);
  RUN_TEST(test_begin_failure_is_read_failed);
  return UNITY_END();
}
