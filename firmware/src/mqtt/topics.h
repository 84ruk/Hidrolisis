#pragma once
#include <Arduino.h>
#include "../config.h"

// Helpers inline para generar los topics MQTT del dispositivo.
// Formato: reactor/{deviceId}/{canal}

// ── Proceso ────────────────────────────────────────────────────────────────────
inline String topicTelemetry() { return String("reactor/") + DEVICE_ID + "/telemetry"; }
inline String topicAlarm()     { return String("reactor/") + DEVICE_ID + "/alarm";     }
inline String topicEvent()     { return String("reactor/") + DEVICE_ID + "/event";     }
inline String topicCommand()   { return String("reactor/") + DEVICE_ID + "/command";   }

// ── Gestión de dispositivos ────────────────────────────────────────────────────
/** Publicado por el device cada 30 s para mantener presencia (QoS 0). */
inline String topicHeartbeat()  { return String("reactor/") + DEVICE_ID + "/heartbeat";   }

/** Config push del backend → device. Retain=true (QoS 1). */
inline String topicConfig()     { return String("reactor/") + DEVICE_ID + "/config";      }

/** ACK del device al backend tras aplicar/rechazar config (QoS 1). */
inline String topicConfigAck()  { return String("reactor/") + DEVICE_ID + "/config/ack";  }

/** Trigger de OTA enviado por el backend (QoS 1). */
inline String topicOtaTrigger() { return String("reactor/") + DEVICE_ID + "/ota/trigger"; }

/** Status OTA publicado por el device (QoS 1). */
inline String topicOtaStatus()  { return String("reactor/") + DEVICE_ID + "/ota/status";  }
