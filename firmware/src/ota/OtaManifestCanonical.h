#pragma once

#include <cstddef>

namespace ota_manifest {

/** Campos firmados ADR-B1 §3.1 (sin signature / url). */
struct ManifestFields {
  int schemaVersion;
  const char* keyId;
  const char* target;
  const char* channel;
  const char* version;
  int versionInt;
  const char* updateId;
  const char* deviceId;
  const char* artifactRef;
  int sizeBytes;
  const char* sha256;
  const char* issuedAt;
  const char* expiresAt;
};

/**
 * Serializa material canónico `name=value\n` (orden fijo + newline final).
 * @return bytes escritos (sin NUL), o 0 si overflow / campos vacíos.
 */
size_t buildCanonicalMaterial(
    const ManifestFields& fields,
    char* out,
    size_t outCap);

}  // namespace ota_manifest
