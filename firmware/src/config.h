#pragma once

// ─── Firmware ──────────────────────────────────────────────────────────────────
#define FIRMWARE_VERSION  "1.0.0"

// ─── WiFi ──────────────────────────────────────────────────────────────────────
#define WIFI_SSID       "YOUR_SSID"
#define WIFI_PASSWORD   "YOUR_PASSWORD"

// ─── MQTT ──────────────────────────────────────────────────────────────────────
// IP del broker en la red local (donde corre docker compose)
#define MQTT_BROKER     "192.168.1.100"
#define MQTT_PORT       1883
#define MQTT_CLIENT_ID  "reactor-001"
#define DEVICE_ID       "reactor-001"

// Credenciales MQTT — deben coincidir con mosquitto/passwd generado por setup-mqtt-auth.sh
// Dejar vacío ("") si el broker corre sin autenticación (desarrollo local)
#define MQTT_USERNAME   ""
#define MQTT_PASSWORD   ""

// ─── I2C ───────────────────────────────────────────────────────────────────────
#define I2C_SDA         21
#define I2C_SCL         22

// ─── ADS1115 — Sensor de temperatura (Pt100 via 4-20 mA, 0-150 °C) ────────────
// Rango: 4 mA = 0 °C · 20 mA = 150 °C
// Resistencia de carga recomendada: 100 Ω → 0.4 V … 2.0 V (dentro de ±2.048 V)
#define ADS_I2C_ADDR    0x48
#define ADS_CHANNEL     0         // A0 single-ended
#define SHUNT_OHMS      100.0f    // Ω — ajustar según resistor de carga real
#define TEMP_RANGE_MIN  0.0f      // °C a 4 mA
#define TEMP_RANGE_MAX  150.0f    // °C a 20 mA
#define CURRENT_MIN_A   0.004f    // 4 mA
#define CURRENT_MAX_A   0.020f    // 20 mA

// ─── Atlas Scientific EZO-pH (I2C) ─────────────────────────────────────────────
// ADS1115 = 0x48 · EZO-pH = 0x63 → sin conflicto de dirección
#define PH_I2C_ADDR     0x63
#define PH_READ_DELAY   900       // ms que requiere Atlas tras enviar comando "R"

// ─── Actuadores ────────────────────────────────────────────────────────────────
#define HEATER_PIN      26        // Salida digital → SSR calentador
#define PUMP_STEP_PIN   25        // Pulso → bomba dosificadora peristáltica
#define PUMP_PULSE_MS   50        // Duración del pulso (ms)
#define PUMP_ML_PER_STEP  0.125f  // Calibración inicial: mL por pulso

// ─── Parámetros de proceso — valores por defecto ──────────────────────────────
// El comando START puede sobreescribir todos estos valores en runtime.
#define DEFAULT_TARGET_TEMP_C          55.0f
#define DEFAULT_PH_MIN                 4.5f
#define DEFAULT_PH_MAX                 5.5f
#define DEFAULT_REACTION_MIN           120
#define DEFAULT_INACTIVATION_TEMP_C    85.0f
#define DEFAULT_INACTIVATION_MIN       15

// Tiempo mínimo en STABILIZE antes de pasar a REACTION (ms)
#define STABILIZE_DURATION_MS  (5UL * 60 * 1000)   // 5 min

// ─── Seguridad ─────────────────────────────────────────────────────────────────
#define SAFETY_TEMP_MAX_C      95.0f  // Temperatura máxima absoluta → parada de emergencia
#define PUMP_MAX_PULSES_HOUR   20     // Máximo de pulsos/hora antes de alarma PH_DOSE_LIMIT

// ─── Telemetría ────────────────────────────────────────────────────────────────
#define TELEMETRY_INTERVAL_MS  10000UL  // 10 segundos entre lecturas
