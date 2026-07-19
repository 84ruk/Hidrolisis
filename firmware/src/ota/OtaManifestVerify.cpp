#include "OtaManifestVerify.h"

#include <cstdio>
#include <cctype>
#include <cstring>

#include "mbedtls/error.h"
#include "mbedtls/pk.h"
#include "mbedtls/sha256.h"
#include "mbedtls/version.h"

namespace ota_manifest {
namespace {

bool isLowerHexChar(char c) {
  return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
}

VerifyStatus decodeLowerHex(
    const char* hex,
    unsigned char* out,
    size_t outMax,
    size_t* outLen) {
  if (hex == nullptr || out == nullptr || outLen == nullptr) {
    return VerifyStatus::kInvalidArg;
  }
  const size_t n = std::strlen(hex);
  if (n == 0 || (n % 2) != 0 || (n / 2) > outMax) {
    return VerifyStatus::kBadHex;
  }
  for (size_t i = 0; i < n; ++i) {
    if (!isLowerHexChar(hex[i])) {
      // Mayúsculas u otros caracteres → política canónica fail-closed.
      if (std::isxdigit(static_cast<unsigned char>(hex[i])) &&
          std::isupper(static_cast<unsigned char>(hex[i]))) {
        return VerifyStatus::kUppercaseHexForbidden;
      }
      return VerifyStatus::kBadHex;
    }
  }
  for (size_t i = 0; i < n / 2; ++i) {
    unsigned int byte = 0;
    if (std::sscanf(hex + (2 * i), "%2x", &byte) != 1) {
      return VerifyStatus::kBadHex;
    }
    out[i] = static_cast<unsigned char>(byte);
  }
  *outLen = n / 2;
  return VerifyStatus::kOk;
}

int sha256Once(
    const unsigned char* input,
    size_t inputLen,
    unsigned char output[32]) {
#if MBEDTLS_VERSION_MAJOR >= 3
  return mbedtls_sha256(input, inputLen, output, 0);
#else
  // Arduino-ESP32 / mbedTLS 2.x: one-shot void API deprecated; use _ret.
  return mbedtls_sha256_ret(input, inputLen, output, 0);
#endif
}

}  // namespace

VerifyStatus verifyEcdsaP256Sha256(
    const char* materialUtf8,
    size_t materialLen,
    const char* signatureDerHex,
    const char* publicKeyPem) {
  if (materialUtf8 == nullptr || signatureDerHex == nullptr ||
      publicKeyPem == nullptr || materialLen == 0) {
    return VerifyStatus::kInvalidArg;
  }

  unsigned char signature[128];
  size_t signatureLen = 0;
  const VerifyStatus hexStatus =
      decodeLowerHex(signatureDerHex, signature, sizeof(signature), &signatureLen);
  if (hexStatus != VerifyStatus::kOk) {
    return hexStatus;
  }

  unsigned char hash[32];
  if (sha256Once(
          reinterpret_cast<const unsigned char*>(materialUtf8),
          materialLen,
          hash) != 0) {
    return VerifyStatus::kVerifyFailed;
  }

  mbedtls_pk_context pk;
  mbedtls_pk_init(&pk);
  // PEM parse requiere buffer con NUL incluido en la longitud.
  const size_t pemLen = std::strlen(publicKeyPem) + 1;
  const int parseRc = mbedtls_pk_parse_public_key(
      &pk,
      reinterpret_cast<const unsigned char*>(publicKeyPem),
      pemLen);
  if (parseRc != 0) {
    mbedtls_pk_free(&pk);
    return VerifyStatus::kParseKeyFailed;
  }

  const int verifyRc = mbedtls_pk_verify(
      &pk,
      MBEDTLS_MD_SHA256,
      hash,
      sizeof(hash),
      signature,
      signatureLen);
  mbedtls_pk_free(&pk);

  return verifyRc == 0 ? VerifyStatus::kOk : VerifyStatus::kVerifyFailed;
}

}  // namespace ota_manifest
