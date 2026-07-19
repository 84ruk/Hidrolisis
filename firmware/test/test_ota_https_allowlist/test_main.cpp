#include <cstring>
#include <unity.h>

#include "../../src/ota/OtaHttpsAllowlist.cpp"

void test_https_allowlist_localhost() {
  TEST_ASSERT_TRUE(
      ota_https::isUrlAllowed("http://localhost:3001/ota/download/abc",
                              "localhost,127.0.0.1"));
  TEST_ASSERT_TRUE(
      ota_https::isUrlAllowed("https://127.0.0.1/x", "localhost,127.0.0.1"));
}

void test_https_allowlist_rejects_unknown_host() {
  TEST_ASSERT_FALSE(
      ota_https::isUrlAllowed("https://evil.example/ota", "localhost,127.0.0.1"));
}

void test_https_allowlist_fail_closed_empty() {
  TEST_ASSERT_FALSE(
      ota_https::isUrlAllowed("https://localhost/x", ""));
}

void test_extract_host() {
  char host[64];
  TEST_ASSERT_TRUE(ota_https::extractHost("https://api.example.com:443/path", host, sizeof(host)));
  TEST_ASSERT_EQUAL_STRING("api.example.com", host);
}

int main(int argc, char** argv) {
  UNITY_BEGIN();
  RUN_TEST(test_https_allowlist_localhost);
  RUN_TEST(test_https_allowlist_rejects_unknown_host);
  RUN_TEST(test_https_allowlist_fail_closed_empty);
  RUN_TEST(test_extract_host);
  return UNITY_END();
}
