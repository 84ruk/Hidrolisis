#include "OtaManifestCanonical.h"

#include <ArduinoJson.h>

namespace ota_manifest {

bool extractFieldsFromTrigger(const JsonDocument& doc, ManifestFields* out) {
  if (out == nullptr) return false;
  out->schemaVersion = doc["schemaVersion"] | 0;
  out->keyId = doc["keyId"] | "";
  out->target = doc["target"] | "";
  out->channel = doc["channel"] | "";
  out->version = doc["version"] | "";
  out->versionInt = doc["versionInt"] | 0;
  out->updateId = doc["updateId"] | "";
  out->deviceId = doc["deviceId"] | "";
  out->artifactRef = doc["artifactRef"] | "";
  out->sizeBytes = doc["sizeBytes"] | 0;
  out->sha256 = doc["sha256"] | "";
  out->issuedAt = doc["issuedAt"] | "";
  out->expiresAt = doc["expiresAt"] | "";

  if (out->schemaVersion != 1) return false;
  if (out->keyId[0] == '\0' || out->target[0] == '\0' || out->channel[0] == '\0') {
    return false;
  }
  if (out->version[0] == '\0' || out->updateId[0] == '\0' || out->deviceId[0] == '\0') {
    return false;
  }
  if (out->artifactRef[0] == '\0' || out->sha256[0] == '\0') return false;
  if (out->issuedAt[0] == '\0' || out->expiresAt[0] == '\0') return false;
  if (out->versionInt <= 0 || out->sizeBytes <= 0) return false;
  return true;
}

}  // namespace ota_manifest
