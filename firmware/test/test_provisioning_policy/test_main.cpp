#include <unity.h>
#include "../../src/provision/ProvisioningPolicy.h"

void test_retry_backoff_sequence_with_jitter() {
    TEST_ASSERT_EQUAL_UINT32(30000UL, provisioningRetryDelayMs(0, 0));
    TEST_ASSERT_EQUAL_UINT32(35000UL, provisioningRetryDelayMs(0, 5000));
    TEST_ASSERT_EQUAL_UINT32(60000UL, provisioningRetryDelayMs(1, 0));
    TEST_ASSERT_EQUAL_UINT32(120000UL, provisioningRetryDelayMs(2, 0));
    TEST_ASSERT_EQUAL_UINT32(300000UL, provisioningRetryDelayMs(8, 5000));
}

void test_retry_jitter_is_capped() {
    TEST_ASSERT_EQUAL_UINT32(35000UL, provisioningRetryDelayMs(0, 999999));
}

void test_http_error_classification() {
    TEST_ASSERT_EQUAL(
        (int)ProvisioningResult::CLAIM_INVALID,
        (int)classifyProvisioningHttpFailure(401, "{\"code\":\"TOKEN_INVALID\"}")
    );
    TEST_ASSERT_EQUAL(
        (int)ProvisioningResult::CLAIM_EXPIRED,
        (int)classifyProvisioningHttpFailure(401, "{\"code\":\"TOKEN_EXPIRED\"}")
    );
    TEST_ASSERT_EQUAL(
        (int)ProvisioningResult::CLAIM_INVALID,
        (int)classifyProvisioningHttpFailure(403, "{\"code\":\"DEVICE_NOT_AUTHORIZED\"}")
    );
    TEST_ASSERT_EQUAL(
        (int)ProvisioningResult::BACKEND_RETRYABLE,
        (int)classifyProvisioningHttpFailure(503, "{\"code\":\"BACKEND_UNAVAILABLE\"}")
    );
    TEST_ASSERT_EQUAL(
        (int)ProvisioningResult::BACKEND_RETRYABLE,
        (int)classifyProvisioningHttpFailure(-1, "")
    );
    TEST_ASSERT_EQUAL(
        (int)ProvisioningResult::RESPONSE_INVALID,
        (int)classifyProvisioningHttpFailure(400, "{}")
    );
}

void test_state_mapping() {
    TEST_ASSERT_EQUAL(
        (int)OnboardingState::PROVISIONED,
        (int)stateAfterProvisioningResult(ProvisioningResult::SUCCESS, true)
    );
    TEST_ASSERT_EQUAL(
        (int)OnboardingState::UNCONFIGURED,
        (int)stateAfterProvisioningResult(ProvisioningResult::WIFI_FAILURE, true)
    );
    TEST_ASSERT_EQUAL(
        (int)OnboardingState::CLAIM_REQUIRED,
        (int)stateAfterProvisioningResult(ProvisioningResult::CLAIM_EXPIRED, true)
    );
    TEST_ASSERT_EQUAL(
        (int)OnboardingState::PROVISION_FAILED_RETRYABLE,
        (int)stateAfterProvisioningResult(ProvisioningResult::BACKEND_RETRYABLE, true)
    );
    TEST_ASSERT_EQUAL(
        (int)OnboardingState::WIFI_SAVED_PENDING_CLAIM,
        (int)stateAfterProvisioningResult(ProvisioningResult::RESPONSE_INVALID, true)
    );
    TEST_ASSERT_EQUAL(
        (int)OnboardingState::UNCONFIGURED,
        (int)stateAfterProvisioningResult(ProvisioningResult::RESPONSE_INVALID, false)
    );
}

int main(int argc, char** argv) {
    UNITY_BEGIN();
    RUN_TEST(test_retry_backoff_sequence_with_jitter);
    RUN_TEST(test_retry_jitter_is_capped);
    RUN_TEST(test_http_error_classification);
    RUN_TEST(test_state_mapping);
    return UNITY_END();
}
