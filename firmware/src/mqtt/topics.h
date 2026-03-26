#pragma once
#include <Arduino.h>
#include "../config.h"

// Helpers inline para generar los topics MQTT del dispositivo.
// Formato: reactor/{deviceId}/{canal}

inline String topicTelemetry() { return String("reactor/") + DEVICE_ID + "/telemetry"; }
inline String topicAlarm()     { return String("reactor/") + DEVICE_ID + "/alarm";     }
inline String topicEvent()     { return String("reactor/") + DEVICE_ID + "/event";     }
inline String topicCommand()   { return String("reactor/") + DEVICE_ID + "/command";   }
