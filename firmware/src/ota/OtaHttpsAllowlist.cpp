#include "OtaHttpsAllowlist.h"

#include <cctype>
#include <cstring>

namespace ota_https {
namespace {

bool hostEqualsIgnoreCase(const char* a, const char* b) {
  if (a == nullptr || b == nullptr) return false;
  while (*a && *b) {
    const char ca = static_cast<char>(std::tolower(static_cast<unsigned char>(*a)));
    const char cb = static_cast<char>(std::tolower(static_cast<unsigned char>(*b)));
    if (ca != cb) return false;
    ++a;
    ++b;
  }
  return *a == '\0' && *b == '\0';
}

bool hostInList(const char* host, const char* allowlistCsv) {
  if (host == nullptr || host[0] == '\0' || allowlistCsv == nullptr) return false;
  const char* p = allowlistCsv;
  while (*p) {
    while (*p == ' ' || *p == '\t' || *p == ',') ++p;
    if (*p == '\0') break;
    char token[128];
    size_t n = 0;
    while (*p && *p != ',' && n + 1 < sizeof(token)) {
      if (*p != ' ' && *p != '\t') {
        token[n++] = *p;
      }
      ++p;
    }
    token[n] = '\0';
    if (n > 0 && hostEqualsIgnoreCase(host, token)) return true;
  }
  return false;
}

}  // namespace

bool extractHost(const char* url, char* out, size_t outCap) {
  if (url == nullptr || out == nullptr || outCap < 2) return false;
  out[0] = '\0';
  const char* p = url;
  if (strncmp(p, "https://", 8) == 0) {
    p += 8;
  } else if (strncmp(p, "http://", 7) == 0) {
    p += 7;
  } else {
    return false;
  }
  size_t n = 0;
  while (*p && *p != '/' && *p != ':' && *p != '?' && *p != '#' && n + 1 < outCap) {
    out[n++] = *p++;
  }
  out[n] = '\0';
  return n > 0;
}

bool isUrlAllowed(const char* url, const char* allowlistCsv) {
  if (url == nullptr || allowlistCsv == nullptr || allowlistCsv[0] == '\0') {
    return false;  // fail-closed sin allowlist
  }
#ifdef BUILD_ENV_PROD
  if (strncmp(url, "https://", 8) != 0) return false;
#else
  if (strncmp(url, "https://", 8) != 0 &&
      strncmp(url, "http://", 7) != 0) {
    return false;
  }
#endif
  char host[128];
  if (!extractHost(url, host, sizeof(host))) return false;
  return hostInList(host, allowlistCsv);
}

}  // namespace ota_https
