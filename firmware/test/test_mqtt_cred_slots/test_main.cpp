/**
 * Tests unitarios para MqttCredStore — escritura atómica por slots (TEST-C)
 * + NVS-A pending (F4 C5).
 *
 * Cubre:
 *   - save() escribe en el slot INACTIVO (no en el activo)
 *   - save() conmuta el slot activo en meta tras escritura exitosa
 *   - save() invalida el slot anterior tras conmutación
 *   - load() lee del slot activo
 *   - load() hace fallback al slot alterno si el activo está inválido
 *   - load() actualiza meta cuando usa el fallback (recovery)
 *   - load() retorna provisioned=false si ambos slots son inválidos
 *   - isProvisioned() retorna true si al menos un slot es válido
 *   - isProvisioned() retorna false si ningún slot es válido
 *   - clear() invalida ambos slots y meta
 *   - Rotación doble: slot activo alterna correctamente 0→1→0
 *   - savePending / promotePending / clearPending (mqtt_pend)
 *
 * Native build: PlatformIO native NO compila src/ completo (WiFi/Arduino ESP).
 * Por eso se incluye MqttCredentials.cpp abajo a mano (no test_build_src).
 */

#include <unity.h>
#include <Preferences.h>
#include "../../src/config/MqttCredentials.h"
#include "../../src/config/MqttCredentials.cpp"

// ─── Setup / Teardown ─────────────────────────────────────────────────────────

void setUp()    { prefs_mock_reset(); }
void tearDown() {}

// ─── Helpers ─────────────────────────────────────────────────────────────────

static MqttCredentials makeCreds(const char* host, uint16_t port,
                                  const char* user, const char* pass,
                                  bool provisioned = true)
{
    MqttCredentials c{};
    strncpy(c.host,     host, sizeof(c.host) - 1);
    c.port = port;
    strncpy(c.username, user, sizeof(c.username) - 1);
    strncpy(c.password, pass, sizeof(c.password) - 1);
    c.provisioned = provisioned;
    c.version     = 0;
    return c;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

void test_save_and_load_basic() {
    auto creds = makeCreds("mqtt.test.io", 8883, "reactor-001", "s3cr3t");
    TEST_ASSERT_TRUE(MqttCredStore::save(creds, 1));

    auto loaded = MqttCredStore::load();
    TEST_ASSERT_TRUE(loaded.provisioned);
    TEST_ASSERT_EQUAL_STRING("mqtt.test.io", loaded.host);
    TEST_ASSERT_EQUAL_UINT16(8883,           loaded.port);
    TEST_ASSERT_EQUAL_STRING("reactor-001",  loaded.username);
    TEST_ASSERT_EQUAL_STRING("s3cr3t",       loaded.password);
    TEST_ASSERT_EQUAL_UINT32(1,              loaded.version);
}

void test_save_writes_to_inactive_slot() {
    // Estado inicial: slot activo = 0 (default de meta vacía)
    // save() debe escribir en slot 1 (inactivo) y conmutar a 1
    auto c = makeCreds("broker.local", 1883, "dev-001", "pwd-v1");
    MqttCredStore::save(c, 1);

    // Verificar que el slot activo ahora es 1
    Preferences meta;
    meta.begin("mqtt_meta", true);
    uint8_t active = meta.getUChar("active", 0);
    meta.end();
    TEST_ASSERT_EQUAL_UINT8(1, active);

    // Verificar que el slot 0 fue invalidado
    Preferences s0;
    s0.begin("mqtt_s0", true);
    bool valid0 = s0.getBool("valid", true);  // default true → si no existe, retorna true
    s0.end();
    // Después de save(), slot 0 debe estar inválido
    TEST_ASSERT_FALSE(valid0);
}

void test_save_second_rotation_returns_to_slot_0() {
    auto c1 = makeCreds("broker.local", 1883, "dev-001", "pwd-v1");
    auto c2 = makeCreds("broker.local", 1883, "dev-001", "pwd-v2");

    MqttCredStore::save(c1, 1);  // slot activo: 0→1
    MqttCredStore::save(c2, 2);  // slot activo: 1→0

    Preferences meta;
    meta.begin("mqtt_meta", true);
    uint8_t active = meta.getUChar("active", 99);
    meta.end();
    TEST_ASSERT_EQUAL_UINT8(0, active);

    // La carga debe retornar los datos de v2
    auto loaded = MqttCredStore::load();
    TEST_ASSERT_EQUAL_UINT32(2, loaded.version);
    TEST_ASSERT_EQUAL_STRING("pwd-v2", loaded.password);
}

void test_load_returns_not_provisioned_when_empty() {
    auto loaded = MqttCredStore::load();
    TEST_ASSERT_FALSE(loaded.provisioned);
}

void test_load_fallback_when_active_slot_invalid() {
    // Guardar creds válidas (van a slot 1, el inactivo inicial)
    auto c = makeCreds("broker.io", 8883, "rct-002", "pass-fallback");
    MqttCredStore::save(c, 5);

    // Corromper el slot activo (slot 1) invalidando su marcador
    Preferences s1;
    s1.begin("mqtt_s1", false);
    s1.putBool("valid", false);
    s1.end();

    // load() debe hacer fallback al slot 0 (que fue el activo anterior, invalido por save())
    // Pero slot 0 también fue invalidado por save()... hmm.
    // Realmente: después de save(), slot 1 tiene los datos y es activo.
    // Si corrompemos slot 1, slot 0 está invalido por save().
    // Entonces ambos inválidos → not provisioned.
    // Para probar el fallback correctamente, necesitamos que el slot alterno sea válido.

    // Setup correcto para fallback:
    //   1. slot 0 tiene datos válidos
    //   2. meta apunta a slot 0 como activo
    //   3. slot 0 está marcado como inválido
    //   4. slot 1 tiene datos válidos
    // → load() debe recuperar desde slot 1

    prefs_mock_reset();

    // Escribir manualmente slot 1 como válido con datos
    Preferences slot1;
    slot1.begin("mqtt_s1", false);
    slot1.putString("host",  "broker.fallback");
    slot1.putUShort("port",  8883);
    slot1.putString("user",  "rct-fb");
    slot1.putString("pass",  "fb-pass");
    slot1.putUInt  ("ver",   7);
    slot1.putBool  ("valid", true);
    slot1.end();

    // meta: activo = 0 (slot 0 será el "activo" pero estará inválido)
    Preferences m;
    m.begin("mqtt_meta", false);
    m.putUChar("active", 0);
    m.end();

    // slot 0: inválido (simula escritura interrumpida)
    Preferences slot0;
    slot0.begin("mqtt_s0", false);
    slot0.putBool("valid", false);
    slot0.end();

    auto loaded = MqttCredStore::load();
    TEST_ASSERT_TRUE(loaded.provisioned);
    TEST_ASSERT_EQUAL_STRING("broker.fallback", loaded.host);
    TEST_ASSERT_EQUAL_STRING("fb-pass",         loaded.password);
    TEST_ASSERT_EQUAL_UINT32(7,                 loaded.version);
}

void test_load_fallback_updates_active_slot_meta() {
    // Misma preparación que test anterior — slot 0 activo pero inválido, slot 1 válido
    Preferences slot1;
    slot1.begin("mqtt_s1", false);
    slot1.putString("host",  "broker.b");
    slot1.putUShort("port",  1883);
    slot1.putString("user",  "rct-b");
    slot1.putString("pass",  "pass-b");
    slot1.putUInt  ("ver",   3);
    slot1.putBool  ("valid", true);
    slot1.end();

    Preferences m;
    m.begin("mqtt_meta", false);
    m.putUChar("active", 0);
    m.end();

    Preferences slot0;
    slot0.begin("mqtt_s0", false);
    slot0.putBool("valid", false);
    slot0.end();

    MqttCredStore::load();

    // Tras el fallback, meta debe apuntar al slot 1 (el que se usó)
    Preferences meta;
    meta.begin("mqtt_meta", true);
    uint8_t active = meta.getUChar("active", 0);
    meta.end();
    TEST_ASSERT_EQUAL_UINT8(1, active);
}

void test_is_provisioned_true_after_save() {
    TEST_ASSERT_FALSE(MqttCredStore::isProvisioned());

    auto c = makeCreds("broker.x", 8883, "r-001", "pwd");
    MqttCredStore::save(c, 1);

    TEST_ASSERT_TRUE(MqttCredStore::isProvisioned());
}

void test_is_provisioned_false_when_empty() {
    TEST_ASSERT_FALSE(MqttCredStore::isProvisioned());
}

void test_clear_removes_all_credentials() {
    auto c = makeCreds("broker.x", 8883, "r-001", "pwd");
    MqttCredStore::save(c, 1);
    TEST_ASSERT_TRUE(MqttCredStore::isProvisioned());

    MqttCredStore::clear();

    TEST_ASSERT_FALSE(MqttCredStore::isProvisioned());
    auto loaded = MqttCredStore::load();
    TEST_ASSERT_FALSE(loaded.provisioned);
}

void test_version_increments_correctly() {
    auto c1 = makeCreds("b.io", 8883, "r", "p1");
    auto c2 = makeCreds("b.io", 8883, "r", "p2");

    MqttCredStore::save(c1, 10);
    TEST_ASSERT_EQUAL_UINT32(10, MqttCredStore::load().version);

    MqttCredStore::save(c2, 11);
    TEST_ASSERT_EQUAL_UINT32(11, MqttCredStore::load().version);
}

void test_fields_stored_correctly_after_rotation() {
    auto c1 = makeCreds("old.broker", 1883, "old-user", "old-pass");
    auto c2 = makeCreds("new.broker", 8883, "new-user", "new-pass");

    MqttCredStore::save(c1, 1);
    MqttCredStore::save(c2, 2);

    auto loaded = MqttCredStore::load();
    TEST_ASSERT_EQUAL_STRING("new.broker", loaded.host);
    TEST_ASSERT_EQUAL_UINT16(8883,         loaded.port);
    TEST_ASSERT_EQUAL_STRING("new-user",   loaded.username);
    TEST_ASSERT_EQUAL_STRING("new-pass",   loaded.password);
    TEST_ASSERT_EQUAL_UINT32(2,            loaded.version);
}

// ─── NVS-A pending (F4 C5) ────────────────────────────────────────────────────

static const char* PEND_RID  = "0123456789abcdef0123456789abcdef";
static const char* PEND_RID2 = "fedcba9876543210fedcba9876543210";

void test_save_pending_durable_keeps_active_intact() {
    auto active = makeCreds("broker.local", 1883, "reactor-001", "old-secret");
    TEST_ASSERT_TRUE(MqttCredStore::save(active, 1));

    TEST_ASSERT_EQUAL((int)SavePendingResult::Saved,
                      (int)MqttCredStore::savePending(PEND_RID, "new-secret"));
    TEST_ASSERT_TRUE(MqttCredStore::hasValidPending());

    auto still = MqttCredStore::load();
    TEST_ASSERT_EQUAL_STRING("old-secret", still.password);
    TEST_ASSERT_EQUAL_UINT32(1, still.version);

    char rid[33] = {};
    char pass[129] = {};
    TEST_ASSERT_TRUE(MqttCredStore::loadPending(rid, sizeof(rid), pass, sizeof(pass)));
    TEST_ASSERT_EQUAL_STRING(PEND_RID, rid);
    TEST_ASSERT_EQUAL_STRING("new-secret", pass);
}

void test_save_pending_idempotent_same_rotation() {
    auto active = makeCreds("broker.local", 1883, "reactor-001", "old-secret");
    MqttCredStore::save(active, 1);
    TEST_ASSERT_EQUAL((int)SavePendingResult::Saved,
                      (int)MqttCredStore::savePending(PEND_RID, "new-secret"));
    TEST_ASSERT_EQUAL((int)SavePendingResult::Idempotent,
                      (int)MqttCredStore::savePending(PEND_RID, "ignored-rewrite"));

    char rid[33] = {};
    char pass[129] = {};
    MqttCredStore::loadPending(rid, sizeof(rid), pass, sizeof(pass));
    TEST_ASSERT_EQUAL_STRING("new-secret", pass);
}

void test_save_pending_conflict_different_rotation() {
    auto active = makeCreds("broker.local", 1883, "reactor-001", "old-secret");
    MqttCredStore::save(active, 1);
    MqttCredStore::savePending(PEND_RID, "new-secret");
    TEST_ASSERT_EQUAL((int)SavePendingResult::Conflict,
                      (int)MqttCredStore::savePending(PEND_RID2, "other"));
    TEST_ASSERT_TRUE(MqttCredStore::pendingMatches(PEND_RID));
}

void test_promote_pending_updates_active_and_clears_pend() {
    auto active = makeCreds("broker.local", 1883, "reactor-001", "old-secret");
    MqttCredStore::save(active, 5);
    MqttCredStore::savePending(PEND_RID, "promoted-secret");

    TEST_ASSERT_TRUE(MqttCredStore::promotePending(PEND_RID));
    TEST_ASSERT_FALSE(MqttCredStore::hasValidPending());

    auto loaded = MqttCredStore::load();
    TEST_ASSERT_EQUAL_STRING("promoted-secret", loaded.password);
    TEST_ASSERT_EQUAL_STRING("reactor-001", loaded.username);
    TEST_ASSERT_EQUAL_UINT32(6, loaded.version);
}

void test_promote_pending_mismatch_fails() {
    auto active = makeCreds("broker.local", 1883, "reactor-001", "old-secret");
    MqttCredStore::save(active, 1);
    MqttCredStore::savePending(PEND_RID, "new-secret");
    TEST_ASSERT_FALSE(MqttCredStore::promotePending(PEND_RID2));
    TEST_ASSERT_TRUE(MqttCredStore::hasValidPending());
    TEST_ASSERT_EQUAL_STRING("old-secret", MqttCredStore::load().password);
}

void test_clear_pending_requires_matching_rotation() {
    auto active = makeCreds("broker.local", 1883, "reactor-001", "old-secret");
    MqttCredStore::save(active, 1);
    MqttCredStore::savePending(PEND_RID, "new-secret");
    TEST_ASSERT_FALSE(MqttCredStore::clearPending(PEND_RID2));
    TEST_ASSERT_TRUE(MqttCredStore::hasValidPending());
    TEST_ASSERT_TRUE(MqttCredStore::clearPending(PEND_RID));
    TEST_ASSERT_FALSE(MqttCredStore::hasValidPending());
}

void test_clear_wipes_pending_namespace() {
    auto active = makeCreds("broker.local", 1883, "reactor-001", "old-secret");
    MqttCredStore::save(active, 1);
    MqttCredStore::savePending(PEND_RID, "new-secret");
    MqttCredStore::clear();
    TEST_ASSERT_FALSE(MqttCredStore::hasValidPending());
    TEST_ASSERT_FALSE(MqttCredStore::isProvisioned());
}

// ─── Main ─────────────────────────────────────────────────────────────────────

_SerialStub Serial;

int main() {
    UNITY_BEGIN();

    RUN_TEST(test_save_and_load_basic);
    RUN_TEST(test_save_writes_to_inactive_slot);
    RUN_TEST(test_save_second_rotation_returns_to_slot_0);
    RUN_TEST(test_load_returns_not_provisioned_when_empty);
    RUN_TEST(test_load_fallback_when_active_slot_invalid);
    RUN_TEST(test_load_fallback_updates_active_slot_meta);
    RUN_TEST(test_is_provisioned_true_after_save);
    RUN_TEST(test_is_provisioned_false_when_empty);
    RUN_TEST(test_clear_removes_all_credentials);
    RUN_TEST(test_version_increments_correctly);
    RUN_TEST(test_fields_stored_correctly_after_rotation);

    RUN_TEST(test_save_pending_durable_keeps_active_intact);
    RUN_TEST(test_save_pending_idempotent_same_rotation);
    RUN_TEST(test_save_pending_conflict_different_rotation);
    RUN_TEST(test_promote_pending_updates_active_and_clears_pend);
    RUN_TEST(test_promote_pending_mismatch_fails);
    RUN_TEST(test_clear_pending_requires_matching_rotation);
    RUN_TEST(test_clear_wipes_pending_namespace);

    return UNITY_END();
}
