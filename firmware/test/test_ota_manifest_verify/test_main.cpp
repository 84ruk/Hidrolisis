/**
 * 023-B1a — verify mbedTLS del vector golden ADR-B1.
 * Comprueba verify(material, der, pubkey); no re-firma ni igualdad de bytes de firma.
 */
#include <cstring>
#include <string>
#include <unity.h>

#include "../../src/ota/OtaManifestVerify.cpp"

static const char* kGoldenMaterial =
    "schemaVersion=1\n"
    "keyId=root-test-1\n"
    "target=esp32-s3-devkitc-1\n"
    "channel=stable\n"
    "version=1.2.0\n"
    "versionInt=10200\n"
    "updateId=01jqtest000000000000000000\n"
    "deviceId=reactor-golden-001\n"
    "artifactRef=fw:sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n"
    "sizeBytes=1234567\n"
    "sha256=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n"
    "issuedAt=2026-07-18T18:00:00.000Z\n"
    "expiresAt=2026-07-18T18:15:00.000Z\n";

static const char* kGoldenSigHex =
    "30450221008a2a61aa9d21b00c192d67726099ebb754e112852141df207b609fd2e8fa40ec0220"
    "766feb2787c2b48803a090492a0b279d7b41b17628d7c48badc1390fa6f28517";

static const char* kGoldenPubPem =
    "-----BEGIN PUBLIC KEY-----\n"
    "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEKQ31h3yYVVBtDmvGNa+xF69+hf2I\n"
    "IoUfKoLc2/XK7Olk8VY9zQu844NlLKo8oUjvXp3giAppO56BoaA54go0Fg==\n"
    "-----END PUBLIC KEY-----\n";

void test_golden_verify_ok() {
  const auto st = ota_manifest::verifyEcdsaP256Sha256(
      kGoldenMaterial,
      std::strlen(kGoldenMaterial),
      kGoldenSigHex,
      kGoldenPubPem);
  TEST_ASSERT_EQUAL_INT(
      static_cast<int>(ota_manifest::VerifyStatus::kOk),
      static_cast<int>(st));
}

void test_reject_device_id_mutation() {
  std::string mutated(kGoldenMaterial);
  const auto pos = mutated.find("reactor-golden-001");
  TEST_ASSERT_NOT_EQUAL((size_t)std::string::npos, pos);
  mutated[pos] = 'R';  // flip case of first char
  const auto st = ota_manifest::verifyEcdsaP256Sha256(
      mutated.c_str(),
      mutated.size(),
      kGoldenSigHex,
      kGoldenPubPem);
  TEST_ASSERT_EQUAL_INT(
      static_cast<int>(ota_manifest::VerifyStatus::kVerifyFailed),
      static_cast<int>(st));
}

void test_reject_truncated_final_newline() {
  const size_t len = std::strlen(kGoldenMaterial);
  TEST_ASSERT_TRUE(len > 0);
  const auto st = ota_manifest::verifyEcdsaP256Sha256(
      kGoldenMaterial,
      len - 1,
      kGoldenSigHex,
      kGoldenPubPem);
  TEST_ASSERT_EQUAL_INT(
      static_cast<int>(ota_manifest::VerifyStatus::kVerifyFailed),
      static_cast<int>(st));
}

void test_reject_uppercase_signature_hex() {
  std::string upper(kGoldenSigHex);
  for (char& c : upper) {
    if (c >= 'a' && c <= 'f') {
      c = static_cast<char>(c - 'a' + 'A');
    }
  }
  const auto st = ota_manifest::verifyEcdsaP256Sha256(
      kGoldenMaterial,
      std::strlen(kGoldenMaterial),
      upper.c_str(),
      kGoldenPubPem);
  TEST_ASSERT_EQUAL_INT(
      static_cast<int>(ota_manifest::VerifyStatus::kUppercaseHexForbidden),
      static_cast<int>(st));
}

int main(int argc, char** argv) {
  UNITY_BEGIN();
  RUN_TEST(test_golden_verify_ok);
  RUN_TEST(test_reject_device_id_mutation);
  RUN_TEST(test_reject_truncated_final_newline);
  RUN_TEST(test_reject_uppercase_signature_hex);
  return UNITY_END();
}
