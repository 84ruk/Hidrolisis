#pragma once

/**
 * 023-T049 — Política de ingress MQTT durante `OtaManager::pumpMqtt()`.
 *
 * El loop principal acepta command/config/credentials/ota.
 * Durante la descarga OTA solo se drena MQTT para TOCTOU de proceso
 * (START/STOP). Config/credentials/ota se ignoran en el callback:
 * - config podría mutar sensorMode → elegibilidad mid-session
 * - ota reentraría handleTrigger / otra descarga
 * - credentials no deben rotar mid-flash
 */
namespace ota_mqtt_pump {

enum class TopicKind {
  Command = 0,
  Config,
  Credentials,
  OtaTrigger,
  Other,
};

/** true solo para command — único path permitido en pumpMqtt. */
inline bool allowDuringOtaPump(TopicKind kind) {
  return kind == TopicKind::Command;
}

}  // namespace ota_mqtt_pump
