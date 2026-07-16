/**
 * Tests unitarios para WifiCredStore — escritura atómica de credenciales WiFi (TEST-C)
 *
 * Cubre:
 *   - save() persiste SSID y contraseña correctamente
 *   - load() retorna configured=false cuando NVS está vacío
 *   - load() retorna configured=true y datos correctos tras save()
 *   - isConfigured() retorna false cuando vacío, true tras save()
 *   - clear() borra credenciales y load() retorna configured=false
 *   - Garantía atómica: si "configured" es false, load() retorna configured=false
 *     aunque el SSID esté escrito (escritura interrumpida antes del paso final)
 *   - save() funciona cuando el SSID tiene exactamente 32 caracteres
 *   - save() sobrescribe credenciales anteriores correctamente
 *   - La contraseña vacía (red abierta) se persiste y recupera correctamente
 */

#include <unity.h>
#include "../../src/config/WifiCredentials.h"

// ─── Setup / Teardown ─────────────────────────────────────────────────────────

void setUp()    { prefs_mock_reset(); }
void tearDown() {}

// ─── Helpers ─────────────────────────────────────────────────────────────────

static WifiConfig makeWifi(const char* ssid, const char* password) {
    WifiConfig c{};
    strncpy(c.ssid,     ssid,     sizeof(c.ssid)     - 1);
    strncpy(c.password, password, sizeof(c.password) - 1);
    c.configured = true;
    return c;
}

// ─── Tests: comportamiento básico ────────────────────────────────────────────

void test_load_returns_unconfigured_when_empty() {
    auto w = WifiCredStore::load();
    TEST_ASSERT_FALSE(w.configured);
}

void test_save_and_load_basic() {
    auto w = makeWifi("MiRedWifi", "contraseña123");
    TEST_ASSERT_TRUE(WifiCredStore::save(w));

    auto loaded = WifiCredStore::load();
    TEST_ASSERT_TRUE(loaded.configured);
    TEST_ASSERT_EQUAL_STRING("MiRedWifi",      loaded.ssid);
    TEST_ASSERT_EQUAL_STRING("contraseña123", loaded.password);
}

void test_is_configured_false_when_empty() {
    TEST_ASSERT_FALSE(WifiCredStore::isConfigured());
}

void test_is_configured_true_after_save() {
    TEST_ASSERT_FALSE(WifiCredStore::isConfigured());
    WifiCredStore::save(makeWifi("TestNet", "testpass"));
    TEST_ASSERT_TRUE(WifiCredStore::isConfigured());
}

void test_clear_removes_credentials() {
    WifiCredStore::save(makeWifi("AnyNet", "anypass"));
    TEST_ASSERT_TRUE(WifiCredStore::isConfigured());

    WifiCredStore::clear();

    TEST_ASSERT_FALSE(WifiCredStore::isConfigured());
    auto loaded = WifiCredStore::load();
    TEST_ASSERT_FALSE(loaded.configured);
}

// ─── Tests: garantía atómica ──────────────────────────────────────────────────

void test_load_returns_unconfigured_if_configured_key_false() {
    // Simula escritura interrumpida: SSID escrito pero "configured" = false
    // (se interrumpió antes del paso final de la escritura atómica)
    Preferences p;
    p.begin("wifi_cfg", false);
    p.putString("ssid", "InterruptedWrite");
    p.putString("pass", "somepassword");
    p.putBool("configured", false);  // paso 3 nunca se ejecutó
    p.end();

    auto loaded = WifiCredStore::load();
    TEST_ASSERT_FALSE(loaded.configured);
    // El SSID no debe usarse si configured=false
}

void test_load_returns_unconfigured_if_configured_key_missing() {
    // Simula NVS con solo el SSID — sin clave "configured" escrita
    // (estado completamente inválido)
    Preferences p;
    p.begin("wifi_cfg", false);
    p.putString("ssid", "PartialWrite");
    p.end();
    // "configured" no fue escrito → getBool default = false

    auto loaded = WifiCredStore::load();
    TEST_ASSERT_FALSE(loaded.configured);
}

// ─── Tests: casos borde ───────────────────────────────────────────────────────

void test_ssid_at_max_length_32_chars() {
    // SSID de exactamente 32 caracteres (máximo WiFi 802.11)
    const char* ssid32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456";  // 32 chars
    TEST_ASSERT_EQUAL_INT(32, (int)strlen(ssid32));

    WifiCredStore::save(makeWifi(ssid32, "p"));

    auto loaded = WifiCredStore::load();
    TEST_ASSERT_TRUE(loaded.configured);
    TEST_ASSERT_EQUAL_STRING(ssid32, loaded.ssid);
}

void test_save_overwrites_previous_credentials() {
    WifiCredStore::save(makeWifi("OldNetwork", "oldpass"));
    WifiCredStore::save(makeWifi("NewNetwork", "newpass"));

    auto loaded = WifiCredStore::load();
    TEST_ASSERT_TRUE(loaded.configured);
    TEST_ASSERT_EQUAL_STRING("NewNetwork", loaded.ssid);
    TEST_ASSERT_EQUAL_STRING("newpass",    loaded.password);
}

void test_empty_password_for_open_network() {
    // Redes abiertas tienen contraseña vacía — debe persistirse y recuperarse
    WifiCredStore::save(makeWifi("OpenNetwork", ""));

    auto loaded = WifiCredStore::load();
    TEST_ASSERT_TRUE(loaded.configured);
    TEST_ASSERT_EQUAL_STRING("OpenNetwork", loaded.ssid);
    TEST_ASSERT_EQUAL_STRING("",            loaded.password);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

_SerialStub Serial;

int main() {
    UNITY_BEGIN();

    RUN_TEST(test_load_returns_unconfigured_when_empty);
    RUN_TEST(test_save_and_load_basic);
    RUN_TEST(test_is_configured_false_when_empty);
    RUN_TEST(test_is_configured_true_after_save);
    RUN_TEST(test_clear_removes_credentials);
    RUN_TEST(test_load_returns_unconfigured_if_configured_key_false);
    RUN_TEST(test_load_returns_unconfigured_if_configured_key_missing);
    RUN_TEST(test_ssid_at_max_length_32_chars);
    RUN_TEST(test_save_overwrites_previous_credentials);
    RUN_TEST(test_empty_password_for_open_network);

    return UNITY_END();
}
