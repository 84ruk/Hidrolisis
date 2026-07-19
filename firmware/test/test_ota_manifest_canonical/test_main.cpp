/**
 * Native: material canónico ADR-B1 idéntico al golden (023 T033).
 */
#include <cstring>
#include <unity.h>

#include "../../src/ota/OtaManifestCanonical.cpp"

static ota_manifest::ManifestFields goldenFields() {
  ota_manifest::ManifestFields f{};
  f.schemaVersion = 1;
  f.keyId = "root-test-1";
  f.target = "esp32-s3-devkitc-1";
  f.channel = "stable";
  f.version = "1.2.0";
  f.versionInt = 10200;
  f.updateId = "01jqtest000000000000000000";
  f.deviceId = "reactor-golden-001";
  f.artifactRef =
      "fw:sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  f.sizeBytes = 1234567;
  f.sha256 =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  f.issuedAt = "2026-07-18T18:00:00.000Z";
  f.expiresAt = "2026-07-18T18:15:00.000Z";
  return f;
}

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

void test_canonical_matches_golden() {
  char buf[1024];
  const auto f = goldenFields();
  const size_t n = ota_manifest::buildCanonicalMaterial(f, buf, sizeof(buf));
  TEST_ASSERT_EQUAL(std::strlen(kGoldenMaterial), n);
  TEST_ASSERT_EQUAL_STRING(kGoldenMaterial, buf);
}

void test_canonical_rejects_empty_device() {
  char buf[1024];
  auto f = goldenFields();
  f.deviceId = "";
  const size_t n = ota_manifest::buildCanonicalMaterial(f, buf, sizeof(buf));
  TEST_ASSERT_EQUAL(0, n);
}

int main(int argc, char** argv) {
  UNITY_BEGIN();
  RUN_TEST(test_canonical_matches_golden);
  RUN_TEST(test_canonical_rejects_empty_device);
  return UNITY_END();
}
