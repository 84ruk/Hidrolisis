#pragma once

/**
 * Raíz pública ECDSA P-256 embebida (023 ADR-B1 §8 — fase intermedia).
 *
 * TEST-ONLY (vector GOLDEN_ECDSA_P256_V1). Sustituir en builds de campo
 * con la raíz de producción vía flag de build / imagen firmada de fábrica.
 * Secure Boot sigue siendo requisito industrial separado.
 */
static const char OTA_ROOT_PUBLIC_KEY_PEM[] =
    "-----BEGIN PUBLIC KEY-----\n"
    "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEKQ31h3yYVVBtDmvGNa+xF69+hf2I\n"
    "IoUfKoLc2/XK7Olk8VY9zQu844NlLKo8oUjvXp3giAppO56BoaA54go0Fg==\n"
    "-----END PUBLIC KEY-----\n";
