#pragma once
#include <Arduino.h>

// Helpers inline para generar los topics MQTT del dispositivo.
// Formato: reactor/{deviceId}/{canal}
//
// El deviceId se pasa como parámetro en runtime — obtenido del campo `deviceId`
// recibido en el provisioning. No hay compile-time DEVICE_ID aquí.

// ── Proceso ────────────────────────────────────────────────────────────────────
inline String topicTelemetry(const char* id) { return String("reactor/") + id + "/telemetry"; }
inline String topicAlarm    (const char* id) { return String("reactor/") + id + "/alarm";     }
inline String topicEvent    (const char* id) { return String("reactor/") + id + "/event";     }
inline String topicCommand  (const char* id) { return String("reactor/") + id + "/command";   }

// ── Gestión de dispositivos ────────────────────────────────────────────────────
/** Publicado por el device cada 30 s para mantener presencia (QoS 0). */
inline String topicHeartbeat (const char* id) { return String("reactor/") + id + "/heartbeat";    }

/** Config push del backend → device. Retain=true (QoS 1). */
inline String topicConfig    (const char* id) { return String("reactor/") + id + "/config";       }

/** ACK del device al backend tras aplicar/rechazar config (QoS 1). */
inline String topicConfigAck (const char* id) { return String("reactor/") + id + "/config/ack";   }

/** Trigger de OTA enviado por el backend (QoS 1). */
inline String topicOtaTrigger(const char* id) { return String("reactor/") + id + "/ota/trigger";  }

/** Status OTA publicado por el device (QoS 1). */
inline String topicOtaStatus (const char* id) { return String("reactor/") + id + "/ota/status";   }

// ── Rotación de credenciales (F4-B legacy + F4 lifecycle) ─────────────────────
/** Backend → device: nuevas credenciales MQTT F4-B (QoS 1, NUNCA retain). */
inline String topicCredentials   (const char* id) { return String("reactor/") + id + "/credentials";     }

/** Device → backend: ACK de credenciales guardadas F4-B (QoS 1). */
inline String topicCredentialsAck(const char* id) { return String("reactor/") + id + "/credentials/ack"; }

/** Backend → device: prepare lifecycle (rotationId + password). */
inline String topicCredentialsPrepare (const char* id) { return String("reactor/") + id + "/credentials/prepare";  }
/** Backend → device: commit — usar pending. */
inline String topicCredentialsCommit  (const char* id) { return String("reactor/") + id + "/credentials/commit";   }
/** Backend → device: finalize — promover pending durable. */
inline String topicCredentialsFinalize(const char* id) { return String("reactor/") + id + "/credentials/finalize"; }
/** Backend → device: abort — limpiar pending. */
inline String topicCredentialsAbort   (const char* id) { return String("reactor/") + id + "/credentials/abort";    }

/** Device → backend: pending guardado (saved|error). */
inline String topicCredentialsSaved     (const char* id) { return String("reactor/") + id + "/credentials/saved";      }
/** Device → backend: reconectado con pending. */
inline String topicCredentialsConnected (const char* id) { return String("reactor/") + id + "/credentials/connected";  }
/** Device → backend: promote durable OK. */
inline String topicCredentialsFinalized (const char* id) { return String("reactor/") + id + "/credentials/finalized";  }
