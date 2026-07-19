/**
 * ConfirmedOtaState — pending/confirmed/brownout (023 T030 OK formal).
 * Usa Preferences stub nativo.
 */
#include <cstring>
#include <unity.h>

#include "../../src/ota/OtaConfirmedStateStore.cpp"

_SerialStub Serial;

void setUp() { prefs_mock_reset(); }
void tearDown() {}

static OtaImageIdentity makeId(uint32_t v, const char* uid, const char* sha) {
  OtaImageIdentity id{};
  id.versionInt = v;
  std::strncpy(id.updateId, uid, sizeof(id.updateId) - 1);
  std::strncpy(id.imageSha256, sha, sizeof(id.imageSha256) - 1);
  return id;
}

void test_bootstrap_and_anti_rollback_floor() {
  TEST_ASSERT_TRUE(OtaConfirmedStateStore::bootstrapConfirmedFromRunning(10000));
  TEST_ASSERT_EQUAL_UINT32(10000, OtaConfirmedStateStore::confirmedVersionIntOrZero());
  TEST_ASSERT_FALSE(OtaConfirmedStateStore::isNewOtaBlocked());
}

void test_pending_promote_on_health_ok() {
  TEST_ASSERT_TRUE(OtaConfirmedStateStore::bootstrapConfirmedFromRunning(10000));
  const auto cand = makeId(
      10200, "upd-1",
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
  TEST_ASSERT_TRUE(OtaConfirmedStateStore::savePending(cand));

  const auto r = OtaConfirmedStateStore::reconcileOnBoot(
      10200, /*wasPendingVerify=*/true, /*localHealthOk=*/true);
  TEST_ASSERT_EQUAL_INT(
      static_cast<int>(OtaConfirmReconcileResult::kPromotedPending),
      static_cast<int>(r));
  TEST_ASSERT_EQUAL_UINT32(10200, OtaConfirmedStateStore::confirmedVersionIntOrZero());
  OtaImageIdentity pend{};
  TEST_ASSERT_FALSE(OtaConfirmedStateStore::loadPending(&pend));
}

void test_discard_pending_when_old_image_returns() {
  TEST_ASSERT_TRUE(OtaConfirmedStateStore::bootstrapConfirmedFromRunning(10000));
  const auto cand = makeId(
      10200, "upd-2",
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
  TEST_ASSERT_TRUE(OtaConfirmedStateStore::savePending(cand));

  // Rollback: running vuelve a 10000, no PENDING_VERIFY.
  const auto r = OtaConfirmedStateStore::reconcileOnBoot(10000, false, false);
  TEST_ASSERT_EQUAL_INT(
      static_cast<int>(OtaConfirmReconcileResult::kDiscardedPendingRollback),
      static_cast<int>(r));
  TEST_ASSERT_EQUAL_UINT32(10000, OtaConfirmedStateStore::confirmedVersionIntOrZero());
  OtaImageIdentity pend{};
  TEST_ASSERT_FALSE(OtaConfirmedStateStore::loadPending(&pend));
}

void test_brownout_promote_when_pending_matches_running() {
  TEST_ASSERT_TRUE(OtaConfirmedStateStore::bootstrapConfirmedFromRunning(10000));
  const auto cand = makeId(
      10200, "upd-3",
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  TEST_ASSERT_TRUE(OtaConfirmedStateStore::savePending(cand));

  // markBootValid ya ocurrió; pending quedó; running=10200 VALID.
  const auto r = OtaConfirmedStateStore::reconcileOnBoot(10200, false, false);
  TEST_ASSERT_EQUAL_INT(
      static_cast<int>(OtaConfirmReconcileResult::kPromotedPending),
      static_cast<int>(r));
  TEST_ASSERT_EQUAL_UINT32(10200, OtaConfirmedStateStore::confirmedVersionIntOrZero());
}

int main(int argc, char** argv) {
  UNITY_BEGIN();
  RUN_TEST(test_bootstrap_and_anti_rollback_floor);
  RUN_TEST(test_pending_promote_on_health_ok);
  RUN_TEST(test_discard_pending_when_old_image_returns);
  RUN_TEST(test_brownout_promote_when_pending_matches_running);
  return UNITY_END();
}
