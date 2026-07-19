#pragma once

#include <ArduinoJson.h>
#include "OtaManifestCanonical.h"

namespace ota_manifest {

/** Extrae campos firmados del trigger JSON. false si falta alguno. */
bool extractFieldsFromTrigger(const JsonDocument& doc, ManifestFields* out);

}  // namespace ota_manifest
