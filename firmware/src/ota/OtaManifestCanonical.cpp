#include "OtaManifestCanonical.h"

#include <cstdio>
#include <cstring>

namespace ota_manifest {
namespace {

bool appendLine(char* out, size_t outCap, size_t* len, const char* name, const char* value) {
  if (value == nullptr || value[0] == '\0') return false;
  const int n = snprintf(out + *len, outCap - *len, "%s=%s\n", name, value);
  if (n < 0 || static_cast<size_t>(n) >= outCap - *len) return false;
  *len += static_cast<size_t>(n);
  return true;
}

bool appendIntLine(char* out, size_t outCap, size_t* len, const char* name, int value) {
  if (value < 0) return false;
  const int n = snprintf(out + *len, outCap - *len, "%s=%d\n", name, value);
  if (n < 0 || static_cast<size_t>(n) >= outCap - *len) return false;
  *len += static_cast<size_t>(n);
  return true;
}

}  // namespace

size_t buildCanonicalMaterial(
    const ManifestFields& fields,
    char* out,
    size_t outCap) {
  if (out == nullptr || outCap < 2) return 0;
  size_t len = 0;
  out[0] = '\0';

  if (!appendIntLine(out, outCap, &len, "schemaVersion", fields.schemaVersion)) return 0;
  if (!appendLine(out, outCap, &len, "keyId", fields.keyId)) return 0;
  if (!appendLine(out, outCap, &len, "target", fields.target)) return 0;
  if (!appendLine(out, outCap, &len, "channel", fields.channel)) return 0;
  if (!appendLine(out, outCap, &len, "version", fields.version)) return 0;
  if (!appendIntLine(out, outCap, &len, "versionInt", fields.versionInt)) return 0;
  if (!appendLine(out, outCap, &len, "updateId", fields.updateId)) return 0;
  if (!appendLine(out, outCap, &len, "deviceId", fields.deviceId)) return 0;
  if (!appendLine(out, outCap, &len, "artifactRef", fields.artifactRef)) return 0;
  if (!appendIntLine(out, outCap, &len, "sizeBytes", fields.sizeBytes)) return 0;
  if (!appendLine(out, outCap, &len, "sha256", fields.sha256)) return 0;
  if (!appendLine(out, outCap, &len, "issuedAt", fields.issuedAt)) return 0;
  if (!appendLine(out, outCap, &len, "expiresAt", fields.expiresAt)) return 0;
  return len;
}

}  // namespace ota_manifest
