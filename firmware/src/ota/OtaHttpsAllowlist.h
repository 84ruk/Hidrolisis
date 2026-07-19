#pragma once

#include <cstddef>

/**
 * Allowlist de hosts HTTPS para descarga OTA (ADR-B1 §3.4).
 * Lista separada por comas en OTA_HTTPS_HOST_ALLOWLIST (build flag).
 */
namespace ota_https {

/** Extrae host de url http(s)://host[:port]/path]. out sin puerto. */
bool extractHost(const char* url, char* out, size_t outCap);

/**
 * true si url es https:// y host ∈ allowlist.
 * En BUILD_ENV_DEV también acepta http:// solo si host está en allowlist
 * (lab local). En BUILD_ENV_PROD exige https.
 */
bool isUrlAllowed(const char* url, const char* allowlistCsv);

}  // namespace ota_https
