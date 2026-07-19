#pragma once

#include <cstddef>
#include <cstdint>

/**
 * Verificación de manifest OTA firmado (023-B1a / ADR-B1).
 * ECDSA P-256 + SHA-256; firma DER; pubkey SPKI PEM.
 * Solo verify — no firma aquí (fixture privado fuera de Git).
 */
namespace ota_manifest {

enum class VerifyStatus : int {
  kOk = 0,
  kInvalidArg = 1,
  kBadHex = 2,
  kUppercaseHexForbidden = 3,
  kParseKeyFailed = 4,
  kVerifyFailed = 5,
};

/**
 * Verifica firma DER (hex minúscula) sobre material canónico UTF-8.
 * @param materialUtf8 bytes exactos del material (incl. newline final)
 * @param materialLen longitud
 * @param signatureDerHex hex minúscula DER ASN.1
 * @param publicKeyPem SPKI PEM (incl. NUL final no requerido; se pasa length)
 */
VerifyStatus verifyEcdsaP256Sha256(
    const char* materialUtf8,
    size_t materialLen,
    const char* signatureDerHex,
    const char* publicKeyPem);

}  // namespace ota_manifest
