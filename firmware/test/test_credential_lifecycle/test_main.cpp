/**
 * Tests nativos — CredentialLifecyclePolicy (F4 C4)
 *
 * Cubre:
 *   - prepare → commit → finalize (happy path + emit finalized solo tras promote OK)
 *   - timeout pre-finalize vuelve a active
 *   - abort restaura active
 *   - power-loss conceptual (persistencia pending falla)
 *   - duplicados no corrompen
 *   - fallo de promote en finalize no emite finalized
 */

#include <unity.h>
#include <string.h>
#include "../../src/mqtt/CredentialLifecyclePolicy.h"

static const char* RID = "0123456789abcdef0123456789abcdef";
static const char* RID2 = "fedcba9876543210fedcba9876543210";

void setUp() {}
void tearDown() {}

static CredentialLifecycleState fresh() {
    CredentialLifecycleState s{};
    credentialLifecycleReset(s);
    return s;
}

void test_prepare_commit_finalize_happy_path() {
    auto s = fresh();

    auto prep = credentialLifecycleOnPrepare(s, RID, true);
    TEST_ASSERT_TRUE(prep.accepted);
    TEST_ASSERT_TRUE(prep.changed);
    TEST_ASSERT_TRUE(prep.emitSaved);
    TEST_ASSERT_FALSE(prep.emitFinalized);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::Pending, (int)s.phase);
    TEST_ASSERT_TRUE(s.pendingPresent);
    TEST_ASSERT_FALSE(s.pendingEnabled);
    TEST_ASSERT_FALSE(credentialLifecycleShouldUsePending(s));

    auto commit = credentialLifecycleOnCommit(s, RID, 1000, 5000);
    TEST_ASSERT_TRUE(commit.accepted);
    TEST_ASSERT_TRUE(commit.changed);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::AwaitingFinalize, (int)s.phase);
    TEST_ASSERT_TRUE(s.pendingEnabled);
    TEST_ASSERT_TRUE(credentialLifecycleShouldUsePending(s));
    TEST_ASSERT_EQUAL_UINT32(6000, s.finalizeDeadlineMs);

    auto fin = credentialLifecycleOnFinalize(s, RID, true);
    TEST_ASSERT_TRUE(fin.accepted);
    TEST_ASSERT_TRUE(fin.changed);
    TEST_ASSERT_TRUE(fin.emitFinalized);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::Active, (int)s.phase);
    TEST_ASSERT_FALSE(s.pendingPresent);
    TEST_ASSERT_FALSE(s.fallbackAllowed);
    TEST_ASSERT_FALSE(credentialLifecycleShouldUsePending(s));
}

void test_timeout_pre_finalize_reverts_to_active() {
    auto s = fresh();
    credentialLifecycleOnPrepare(s, RID, true);
    credentialLifecycleOnCommit(s, RID, 1000, 5000);

    auto early = credentialLifecycleOnTimeout(s, 5999);
    TEST_ASSERT_FALSE(early.changed);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::AwaitingFinalize, (int)s.phase);

    auto to = credentialLifecycleOnTimeout(s, 6000);
    TEST_ASSERT_TRUE(to.accepted);
    TEST_ASSERT_TRUE(to.changed);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::Active, (int)s.phase);
    // C5: pending se CONSERVA para finalize tardío
    TEST_ASSERT_TRUE(s.pendingPresent);
    TEST_ASSERT_FALSE(s.pendingEnabled);
    TEST_ASSERT_FALSE(credentialLifecycleShouldUsePending(s));
    TEST_ASSERT_TRUE(s.fallbackAllowed);
    TEST_ASSERT_EQUAL_STRING(RID, s.rotationId);
}

void test_late_finalize_after_timeout_fallback() {
    auto s = fresh();
    credentialLifecycleOnPrepare(s, RID, true);
    credentialLifecycleOnCommit(s, RID, 0, 1000);
    credentialLifecycleOnTimeout(s, 1000);

    TEST_ASSERT_TRUE(s.pendingPresent);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::Active, (int)s.phase);

    auto finFail = credentialLifecycleOnFinalize(s, RID, false);
    TEST_ASSERT_TRUE(finFail.accepted);
    TEST_ASSERT_FALSE(finFail.emitFinalized);
    TEST_ASSERT_TRUE(s.pendingPresent);

    auto finOk = credentialLifecycleOnFinalize(s, RID, true);
    TEST_ASSERT_TRUE(finOk.emitFinalized);
    TEST_ASSERT_FALSE(s.pendingPresent);
    TEST_ASSERT_FALSE(s.fallbackAllowed);
}

void test_abort_restores_active() {
    auto s = fresh();
    credentialLifecycleOnPrepare(s, RID, true);
    credentialLifecycleOnCommit(s, RID, 0, 10000);

    auto ab = credentialLifecycleOnAbort(s, RID);
    TEST_ASSERT_TRUE(ab.accepted);
    TEST_ASSERT_TRUE(ab.changed);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::Active, (int)s.phase);
    TEST_ASSERT_FALSE(s.pendingPresent);
    TEST_ASSERT_TRUE(s.fallbackAllowed);

    auto ab2 = credentialLifecycleOnAbort(s, RID);
    TEST_ASSERT_TRUE(ab2.accepted);
    TEST_ASSERT_FALSE(ab2.changed);
}

void test_power_loss_before_pending_persist_stays_active() {
    auto s = fresh();

    auto prep = credentialLifecycleOnPrepare(s, RID, false);
    TEST_ASSERT_FALSE(prep.accepted);
    TEST_ASSERT_FALSE(prep.changed);
    TEST_ASSERT_FALSE(prep.emitSaved);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::Active, (int)s.phase);
    TEST_ASSERT_FALSE(s.pendingPresent);

    // commit sin pending no avanza
    auto commit = credentialLifecycleOnCommit(s, RID, 0, 1000);
    TEST_ASSERT_FALSE(commit.accepted);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::Active, (int)s.phase);
}

void test_duplicates_do_not_corrupt() {
    auto s = fresh();
    credentialLifecycleOnPrepare(s, RID, true);

    auto prepDup = credentialLifecycleOnPrepare(s, RID, true);
    TEST_ASSERT_TRUE(prepDup.accepted);
    TEST_ASSERT_FALSE(prepDup.changed);
    TEST_ASSERT_TRUE(prepDup.emitSaved);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::Pending, (int)s.phase);

    // prepare con otro rotationId mientras hay pending → ignorado
    auto prepOther = credentialLifecycleOnPrepare(s, RID2, true);
    TEST_ASSERT_FALSE(prepOther.accepted);
    TEST_ASSERT_EQUAL_STRING(RID, s.rotationId);

    credentialLifecycleOnCommit(s, RID, 100, 1000);
    auto commitDup = credentialLifecycleOnCommit(s, RID, 200, 1000);
    TEST_ASSERT_TRUE(commitDup.accepted);
    TEST_ASSERT_FALSE(commitDup.changed);
    TEST_ASSERT_EQUAL_UINT32(1100, s.finalizeDeadlineMs);  // deadline original intacto

    auto fin = credentialLifecycleOnFinalize(s, RID, true);
    TEST_ASSERT_TRUE(fin.emitFinalized);

    auto finDup = credentialLifecycleOnFinalize(s, RID, true);
    TEST_ASSERT_FALSE(finDup.accepted);
    TEST_ASSERT_FALSE(finDup.emitFinalized);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::Active, (int)s.phase);

    auto abortDup = credentialLifecycleOnAbort(s, nullptr);
    TEST_ASSERT_TRUE(abortDup.accepted);
    TEST_ASSERT_FALSE(abortDup.changed);
}

void test_finalize_persist_failure_does_not_emit_finalized() {
    auto s = fresh();
    credentialLifecycleOnPrepare(s, RID, true);
    credentialLifecycleOnCommit(s, RID, 0, 5000);

    auto finFail = credentialLifecycleOnFinalize(s, RID, false);
    TEST_ASSERT_TRUE(finFail.accepted);
    TEST_ASSERT_FALSE(finFail.changed);
    TEST_ASSERT_FALSE(finFail.emitFinalized);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::AwaitingFinalize, (int)s.phase);
    TEST_ASSERT_TRUE(s.pendingPresent);
    TEST_ASSERT_TRUE(s.pendingEnabled);
    TEST_ASSERT_TRUE(s.fallbackAllowed);

    // Reintento con persist OK sí emite
    auto finOk = credentialLifecycleOnFinalize(s, RID, true);
    TEST_ASSERT_TRUE(finOk.emitFinalized);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::Active, (int)s.phase);
    TEST_ASSERT_FALSE(s.fallbackAllowed);
}

void test_finalize_ignored_before_commit() {
    auto s = fresh();
    credentialLifecycleOnPrepare(s, RID, true);

    auto fin = credentialLifecycleOnFinalize(s, RID, true);
    TEST_ASSERT_FALSE(fin.accepted);
    TEST_ASSERT_FALSE(fin.emitFinalized);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::Pending, (int)s.phase);
}

void test_abort_during_pending_before_commit() {
    auto s = fresh();
    credentialLifecycleOnPrepare(s, RID, true);

    auto ab = credentialLifecycleOnAbort(s, RID);
    TEST_ASSERT_TRUE(ab.changed);
    TEST_ASSERT_EQUAL((int)CredentialLifecyclePhase::Active, (int)s.phase);
    TEST_ASSERT_FALSE(s.pendingPresent);
}

int main(int argc, char** argv) {
    UNITY_BEGIN();
    RUN_TEST(test_prepare_commit_finalize_happy_path);
    RUN_TEST(test_timeout_pre_finalize_reverts_to_active);
    RUN_TEST(test_late_finalize_after_timeout_fallback);
    RUN_TEST(test_abort_restores_active);
    RUN_TEST(test_power_loss_before_pending_persist_stays_active);
    RUN_TEST(test_duplicates_do_not_corrupt);
    RUN_TEST(test_finalize_persist_failure_does_not_emit_finalized);
    RUN_TEST(test_finalize_ignored_before_commit);
    RUN_TEST(test_abort_during_pending_before_commit);
    return UNITY_END();
}
