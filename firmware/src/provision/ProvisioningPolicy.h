#pragma once
#include <stdint.h>
#include <string.h>

enum class OnboardingState {
    UNCONFIGURED,
    WIFI_SAVED_PENDING_CLAIM,
    PROVISION_FAILED_RETRYABLE,
    CLAIM_REQUIRED,
    PROVISIONED,
};

enum class ProvisioningResult {
    SUCCESS,
    WIFI_FAILURE,
    CLAIM_INVALID,
    CLAIM_EXPIRED,
    BACKEND_RETRYABLE,
    RESPONSE_INVALID,
};

static constexpr uint32_t PROVISION_RETRY_BACKOFF_BASE_MS = 30000UL;
static constexpr uint32_t PROVISION_RETRY_BACKOFF_MAX_MS  = 300000UL;
static constexpr uint32_t PROVISION_RETRY_JITTER_MAX_MS   = 5000UL;

inline ProvisioningResult classifyProvisioningHttpFailure(int httpCode, const char* body) {
    if (httpCode == 401) {
        if (body && strstr(body, "TOKEN_EXPIRED")) {
            return ProvisioningResult::CLAIM_EXPIRED;
        }
        return ProvisioningResult::CLAIM_INVALID;
    }

    if (httpCode == 403) {
        return ProvisioningResult::CLAIM_INVALID;
    }

    if (httpCode == 429 || httpCode >= 500 || httpCode <= 0) {
        return ProvisioningResult::BACKEND_RETRYABLE;
    }

    return ProvisioningResult::RESPONSE_INVALID;
}

inline OnboardingState stateAfterProvisioningResult(ProvisioningResult result, bool wifiConfigured) {
    switch (result) {
        case ProvisioningResult::SUCCESS:
            return OnboardingState::PROVISIONED;
        case ProvisioningResult::WIFI_FAILURE:
            return OnboardingState::UNCONFIGURED;
        case ProvisioningResult::CLAIM_INVALID:
        case ProvisioningResult::CLAIM_EXPIRED:
            return OnboardingState::CLAIM_REQUIRED;
        case ProvisioningResult::BACKEND_RETRYABLE:
            return OnboardingState::PROVISION_FAILED_RETRYABLE;
        case ProvisioningResult::RESPONSE_INVALID:
            return wifiConfigured
                ? OnboardingState::WIFI_SAVED_PENDING_CLAIM
                : OnboardingState::UNCONFIGURED;
    }
    return OnboardingState::UNCONFIGURED;
}

inline uint32_t provisioningRetryDelayMs(uint8_t attempt, uint32_t jitterMs) {
    uint32_t delayMs = PROVISION_RETRY_BACKOFF_BASE_MS;

    for (uint8_t i = 0; i < attempt && delayMs < PROVISION_RETRY_BACKOFF_MAX_MS; i++) {
        delayMs *= 2;
        if (delayMs > PROVISION_RETRY_BACKOFF_MAX_MS) {
            delayMs = PROVISION_RETRY_BACKOFF_MAX_MS;
        }
    }

    if (jitterMs > PROVISION_RETRY_JITTER_MAX_MS) {
        jitterMs = PROVISION_RETRY_JITTER_MAX_MS;
    }

    if (delayMs > PROVISION_RETRY_BACKOFF_MAX_MS - jitterMs) {
        return PROVISION_RETRY_BACKOFF_MAX_MS;
    }

    return delayMs + jitterMs;
}

inline const char* provisioningResultName(ProvisioningResult result) {
    switch (result) {
        case ProvisioningResult::SUCCESS:           return "success";
        case ProvisioningResult::WIFI_FAILURE:      return "wifi_failure";
        case ProvisioningResult::CLAIM_INVALID:     return "claim_invalid";
        case ProvisioningResult::CLAIM_EXPIRED:     return "claim_expired";
        case ProvisioningResult::BACKEND_RETRYABLE: return "backend_retryable";
        case ProvisioningResult::RESPONSE_INVALID:  return "response_invalid";
    }
    return "unknown";
}

inline const char* onboardingStateName(OnboardingState state) {
    switch (state) {
        case OnboardingState::UNCONFIGURED:               return "unconfigured";
        case OnboardingState::WIFI_SAVED_PENDING_CLAIM:   return "wifi_saved_pending_claim";
        case OnboardingState::PROVISION_FAILED_RETRYABLE: return "provision_failed_retryable";
        case OnboardingState::CLAIM_REQUIRED:             return "claim_required";
        case OnboardingState::PROVISIONED:                return "provisioned";
    }
    return "unknown";
}
