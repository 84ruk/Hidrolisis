#pragma once

/**
 * 023-T049 — Sesión OTA no reentrante.
 *
 * Adquirir con tryEnter() inmediatamente antes de download/apply.
 * Liberar siempre vía ScopedEnter (destructor) en skip/error/return normal.
 * Defensa en profundidad: handleTrigger rechaza si inProgress(); además
 * pumpMqtt no despacha ota/trigger (OtaMqttPumpIngress).
 *
 * START/STOP: command path (permitido en pump); no usan este gate.
 */
namespace ota_session {

class Gate {
 public:
  /** @return true si esta llamada posee la sesión; false si ya hay OTA en curso. */
  bool tryEnter() {
    if (inProgress_) {
      return false;
    }
    inProgress_ = true;
    return true;
  }

  void exit() { inProgress_ = false; }

  bool inProgress() const { return inProgress_; }

 private:
  bool inProgress_ = false;
};

/** Libera la sesión al salir de scope. Requiere tryEnter() exitoso previo. */
class ScopedEnter {
 public:
  explicit ScopedEnter(Gate& gate) : gate_(gate) {}
  ~ScopedEnter() { gate_.exit(); }
  ScopedEnter(const ScopedEnter&) = delete;
  ScopedEnter& operator=(const ScopedEnter&) = delete;

 private:
  Gate& gate_;
};

}  // namespace ota_session
