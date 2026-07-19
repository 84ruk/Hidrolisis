#pragma once

// ─── Firmware ──────────────────────────────────────────────────────────────────
#ifndef FIRMWARE_VERSION
#define FIRMWARE_VERSION     "1.0.0"
#endif
#ifndef FIRMWARE_VERSION_INT
#define FIRMWARE_VERSION_INT 10000U   // major*10000 + minor*100 + patch — para comparación OTA
#endif

#if defined(OTA_LAB_FORCE_HEALTH_FAIL)
  #if defined(BUILD_ENV_DEV) || defined(BUILD_ENV_PROD)
    #error "OTA_LAB_FORCE_HEALTH_FAIL must not be combined with BUILD_ENV_DEV or BUILD_ENV_PROD (lab-only)"
  #endif
#endif

#if defined(PILOT_SENSORLESS_OTA) && (PILOT_SENSORLESS_OTA != 0)
  #if defined(BUILD_ENV_DEV) || defined(BUILD_ENV_PROD)
    #error "PILOT_SENSORLESS_OTA must not be combined with BUILD_ENV_DEV or BUILD_ENV_PROD (lab_ota_sensorless only)"
  #endif
  #if !defined(OTA_LAB_SIGNED) || !defined(BUILD_ENV_LAB)
    #error "PILOT_SENSORLESS_OTA requires OTA_LAB_SIGNED=1 and BUILD_ENV_LAB=1"
  #endif
#endif

#if defined(OTA_LAB_SIGNED)
  #if defined(BUILD_ENV_PROD)
    #error "OTA_LAB_SIGNED must not be combined with BUILD_ENV_PROD (lab-only)"
  #endif
  #if defined(BUILD_ENV_DEV)
    #error "OTA_LAB_SIGNED must not be combined with BUILD_ENV_DEV; use BUILD_ENV_LAB"
  #endif
  #if !defined(BUILD_ENV_LAB)
    #error "OTA_LAB_SIGNED requires BUILD_ENV_LAB=1"
  #endif
#endif

#if defined(OTA_PROD_SIGNED)
  #if !defined(BUILD_ENV_PROD)
    #error "OTA_PROD_SIGNED requires BUILD_ENV_PROD=1"
  #endif
  #if defined(OTA_LAB_SIGNED) || defined(BUILD_ENV_LAB) || defined(BUILD_ENV_DEV)
    #error "OTA_PROD_SIGNED must not combine with lab/dev flags"
  #endif
#endif

// ─── WiFi ──────────────────────────────────────────────────────────────────────
// Las credenciales WiFi se recopilan en el portal SoftAP durante el provisioning
// y se almacenan en NVS (namespace "wifi_cfg"). No hay credenciales en compile time.
// Ver: firmware/src/config/WifiCredentials.h

// ─── Dispositivo ───────────────────────────────────────────────────────────────
// El deviceId se recibe del backend en la respuesta de provisioning (campo "deviceId")
// y se almacena en NVS como parte de las credenciales MQTT (MqttCredentials.username).
// No hay DEVICE_ID en compile time.
// Ver: firmware/src/config/MqttCredentials.h

// ─── SoftAP provisioning ───────────────────────────────────────────────────────
// Contraseña WPA2 del punto de acceso que abre el ESP32 en modo provisioning.
// El SSID será "reactor-setup-XXYY" (últimos 2 bytes del MAC).
#define SOFTAP_PASSWORD "Reactor2024!"

// ─── Provisioning — URL del backend ───────────────────────────────────────────
// Preferencia: SoftAP (campo "URL del backend") → NVS → PROVISION_URL compile-time.
// Ya NO hay IP LAN hardcodeado silencioso (evita flashear con 192.168.x.x equivocado).
//
// Opcional en compile: -DPROVISION_URL=\"http://TU_IP:3001/provision\"
//   Solo se usa como prefill/fallback si el operador no guarda otra URL en SoftAP.
//
// En env:prod, si defines PROVISION_URL debe ser https://
#ifdef BUILD_ENV_PROD
  #ifndef PROVISION_URL
    #define PROVISION_URL   ""
  #endif
  // Vacío OK (SoftAP pide URL). Si se define, debe ser https://
  static_assert(
    sizeof(PROVISION_URL) <= 1 ||
    (PROVISION_URL[0]=='h' && PROVISION_URL[1]=='t' &&
     PROVISION_URL[2]=='t' && PROVISION_URL[3]=='p' &&
     PROVISION_URL[4]=='s'),
    "PROVISION_URL debe usar https:// en builds de produccion (o dejarse vacio)"
  );
#else
  #ifndef PROVISION_URL
    #define PROVISION_URL   ""
  #endif
#endif

// ─── OTA HTTPS host allowlist (ADR-B1 §3.4 / T030) ────────────────────────────
// CSV de hosts permitidos para URL de descarga. Fail-closed si vacío.
// Prod: definir en build, p. ej. -DOTA_HTTPS_HOST_ALLOWLIST=\"api.example.com\"
#ifndef OTA_HTTPS_HOST_ALLOWLIST
  #ifdef BUILD_ENV_PROD
    #define OTA_HTTPS_HOST_ALLOWLIST ""
  #else
    #define OTA_HTTPS_HOST_ALLOWLIST "localhost,127.0.0.1"
  #endif
#endif

// ─── MQTT broker (fallback de referencia) ─────────────────────────────────────
// Las credenciales y el host real vienen de NVS (obtenidos en provisioning).
// DEV:  puerto 1883 (sin TLS)
// PROD: puerto 8883 (TLS — MqttManager usa WiFiClientSecure en env:prod)
#ifdef BUILD_ENV_PROD
  #define MQTT_PORT_DEFAULT  8883
#else
  #define MQTT_PORT_DEFAULT  1883
#endif

// ─── Logging — control por ambiente ───────────────────────────────────────────
//
// LOG_INFO(fmt, ...)    → siempre imprime (nivel operativo normal)
// LOG_VERBOSE(fmt, ...) → solo en DEV (debug detallado)
// LOG_SENSITIVE(label, value) → en DEV imprime el valor; en PROD imprime [REDACTED]
//
// Usar LOG_SENSITIVE para: passwords, secrets, tokens, claim codes, mac addresses.
// Usar LOG_INFO para: estados, errores, versiones, IDs no sensibles.
//
#define LOG_INFO(fmt, ...)     Serial.printf(fmt, ##__VA_ARGS__)

#ifdef BUILD_ENV_PROD
  #define LOG_VERBOSE(fmt, ...)         /* omitido en prod */
  #define LOG_SENSITIVE(label, value)   Serial.printf("[REDACTED] %s\n", label)
  // setInsecure() en TLS nunca debe usarse en producción.
  // Si el código intenta usarlo bajo BUILD_ENV_PROD, falla en compile.
  #define TLS_SET_INSECURE_FORBIDDEN \
    static_assert(false, "tlsClient.setInsecure() no permitido en builds de produccion — usa setCACert()")
#else
  #define LOG_VERBOSE(fmt, ...)         Serial.printf(fmt, ##__VA_ARGS__)
  #define LOG_SENSITIVE(label, value)   Serial.printf("  [%s]: %s\n", label, (value))
  #define TLS_SET_INSECURE_FORBIDDEN    /* permitido en dev — solo para pruebas locales */
#endif

// ─── Certificados TLS ──────────────────────────────────────────────────────────
//
// Certificado de la CA raíz que firma el certificado del backend (PROVISION_URL)
// y del broker MQTT. Si usan la misma CA (recomendado), basta un solo cert aquí.
//
// Cómo obtenerlo:
//   openssl s_client -connect api.tudominio.com:443 -showcerts 2>/dev/null | \
//     openssl x509 -outform PEM > ca_cert.pem
//
// Pegar el contenido del .pem entre las comillas triple de abajo.
// En DEV con cert autofirmado, también pegar aquí el cert autofirmado.
// En DEV, si se quiere saltar la verificación temporalmente, dejar vacío
// y habilitar TLS_DEV_SKIP_VERIFY en el env:dev. NUNCA en env:prod.
//
static constexpr const char* TLS_CA_CERT = R"(
-----BEGIN CERTIFICATE-----
REEMPLAZAR_CON_CERTIFICADO_REAL_DE_LA_CA
-----END CERTIFICATE-----
)";

// Solo en DEV: permite TLS sin verificar el certificado del servidor.
// Nunca se compila en env:prod (ver macro TLS_SET_INSECURE_FORBIDDEN en config.h).
// Cambiar a false cuando tengas el certificado real configurado en TLS_CA_CERT.
#ifdef BUILD_ENV_DEV
  #define TLS_DEV_SKIP_VERIFY  true
#endif

// ─── I2C ───────────────────────────────────────────────────────────────────────
// ESP32 clásico: GPIO 21/22. ESP32-S3 DevKitC-1: GPIO 8/9 (pines válidos en el chip).
#if CONFIG_IDF_TARGET_ESP32S3
#define I2C_SDA         8
#define I2C_SCL         9
#else
#define I2C_SDA         21
#define I2C_SCL         22
#endif

// ─── ADS1115 — Sensor de temperatura (Pt100 via 4-20 mA, 0-150 °C) ────────────
// Rango: 4 mA = 0 °C · 20 mA = 150 °C
// Resistencia de carga recomendada: 100 Ω → 0.4 V … 2.0 V (dentro de ±2.048 V)
#define ADS_I2C_ADDR    0x48
#define ADS_CHANNEL     0
#define SHUNT_OHMS      100.0f
#define TEMP_RANGE_MIN  0.0f
#define TEMP_RANGE_MAX  150.0f
#define CURRENT_MIN_A   0.004f
#define CURRENT_MAX_A   0.020f

// ─── Atlas Scientific EZO-pH (I2C) ─────────────────────────────────────────────
#define PH_I2C_ADDR     0x63
#define PH_READ_DELAY   900

// ─── Actuadores ────────────────────────────────────────────────────────────────
// Waveshare ESP32-S3-Relay-6CH: CH1=GPIO1, CH2=GPIO2, … activo-HIGH.
// Módulo externo cableado a DevKit: redefine HEATER_PIN/PUMP_STEP_PIN (p.ej. 12/13).
#if CONFIG_IDF_TARGET_ESP32S3
#ifndef HEATER_PIN
#define HEATER_PIN        1
#endif
#ifndef PUMP_STEP_PIN
#define PUMP_STEP_PIN     2
#endif
#else
#ifndef HEATER_PIN
#define HEATER_PIN        26
#endif
#ifndef PUMP_STEP_PIN
#define PUMP_STEP_PIN     25
#endif
#endif
#define PUMP_PULSE_MS     50
#define PUMP_ML_PER_STEP  0.125f
/// Waveshare Relay-6CH: HIGH enciende. Módulos opto “Arduino”: suele ser LOW.
#ifndef RELAYS_ACTIVE_LOW_DEFAULT
#define RELAYS_ACTIVE_LOW_DEFAULT  false
#endif

// ─── Parámetros de proceso — valores por defecto ──────────────────────────────
#define DEFAULT_TARGET_TEMP_C          55.0f
#define DEFAULT_PH_MIN                 4.5f
#define DEFAULT_PH_MAX                 5.5f
#define DEFAULT_REACTION_MIN           120
#define DEFAULT_INACTIVATION_TEMP_C    85.0f
#define DEFAULT_INACTIVATION_MIN       15

#define STABILIZE_DURATION_MS  (5UL * 60 * 1000)

// ─── Seguridad ─────────────────────────────────────────────────────────────────
#define SAFETY_TEMP_MAX_C      95.0f
#define PUMP_MAX_PULSES_HOUR   20

// ─── Telemetría ────────────────────────────────────────────────────────────────
#define TELEMETRY_INTERVAL_MS  10000UL
