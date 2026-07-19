#pragma once

/**
 * Raíz pública ECDSA P-256 — GOLDEN TEST (GOLDEN_ECDSA_P256_V1).
 *
 * TEST-ONLY / CI / env:dev. NO es clave de producción ni de fábrica.
 * BUILD_ENV_PROD no puede incluir este header (ver guard abajo).
 * Lab: secrets/lab_ota/OtaRootPublicKey.lab.h vía env:lab_ota_signed.
 * Prod firmado: OTA_PROD_SIGNED + OtaRootPublicKey.prod.h (fuera de este archivo).
 */

#if defined(BUILD_ENV_PROD)
  #error "OtaRootPublicKey.h (golden TEST) is forbidden under BUILD_ENV_PROD"
#endif

#if defined(OTA_LAB_SIGNED)
  #error "OtaRootPublicKey.h (golden TEST) must not be used with OTA_LAB_SIGNED; use OtaRootPublicKey.lab.h"
#endif

#define OTA_ROOT_KEY_IS_GOLDEN_TEST 1

static const char OTA_ROOT_PUBLIC_KEY_PEM[] =
    "-----BEGIN PUBLIC KEY-----\n"
    "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEKQ31h3yYVVBtDmvGNa+xF69+hf2I\n"
    "IoUfKoLc2/XK7Olk8VY9zQu844NlLKo8oUjvXp3giAppO56BoaA54go0Fg==\n"
    "-----END PUBLIC KEY-----\n";
