#include "Provisioning.h"
#include "SoftApServer.h"
#include "../config/MqttCredentials.h"
#include "../config/WifiCredentials.h"
#include "../config/ProvisionUrlStore.h"
#include "../config.h"
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>

// ─── Constantes ───────────────────────────────────────────────────────────────
static constexpr uint32_t HTTP_TIMEOUT_MS   = 10000UL;   // 10 s para respuesta del backend
static constexpr uint32_t SOFTAP_TIMEOUT_MS = 600000UL;  // 10 min esperando al operador
static constexpr uint32_t WIFI_TIMEOUT_MS   = 30000UL;   // 30 s para conectar al WiFi

static uint32_t retryJitterMs() {
    return (uint32_t)random(0, (long)PROVISION_RETRY_JITTER_MAX_MS + 1);
}

static void logTransition(ProvisioningResult result, OnboardingState state) {
    LOG_INFO("[PROVISION] Resultado=%s estado=%s\n",
             Provisioning::resultName(result),
             Provisioning::stateName(state));
}

static bool requiresNewClaimToken(ProvisioningResult result) {
    return result == ProvisioningResult::CLAIM_INVALID ||
           result == ProvisioningResult::CLAIM_EXPIRED;
}

static bool isLoopbackHost(const char* host) {
    return host &&
           (strcmp(host, "localhost") == 0 ||
            strcmp(host, "127.0.0.1") == 0 ||
            strcmp(host, "::1") == 0);
}

// ─── connectWifi ──────────────────────────────────────────────────────────────

bool Provisioning::connectWifi(const char* ssid, const char* password) {
    LOG_INFO("[PROVISION] Conectando a WiFi '%s'...\n", ssid);
    WiFi.mode(WIFI_STA);
    WiFi.begin(ssid, password);

    const unsigned long deadline = millis() + WIFI_TIMEOUT_MS;
    while (WiFi.status() != WL_CONNECTED && millis() < deadline) {
        delay(500);
        LOG_INFO(".");
    }
    LOG_INFO("\n");

    if (WiFi.status() != WL_CONNECTED) {
        LOG_INFO("[PROVISION] Sin conexion WiFi — SSID: %s\n", ssid);
        return false;
    }
    LOG_INFO("[PROVISION] WiFi OK — IP: %s\n", WiFi.localIP().toString().c_str());
    return true;
}

// ─── callProvisionEndpoint ────────────────────────────────────────────────────

ProvisioningResult Provisioning::callProvisionEndpoint(const char* claimToken, const char* provisionUrl) {
    LOG_INFO("[PROVISION] Contactando servidor...\n");
    LOG_VERBOSE("[PROVISION] URL: %s\n", provisionUrl);

    const String url(provisionUrl);
    const bool useHttps = url.startsWith("https://");
    const bool useHttp  = url.startsWith("http://");
    WiFiClient plainClient;
    WiFiClientSecure tlsClient;
    HTTPClient http;

    if (!useHttp && !useHttps) {
        LOG_INFO("[PROVISION] URL invalida: debe iniciar con http:// o https://\n");
        return ProvisioningResult::RESPONSE_INVALID;
    }

    if (useHttps) {
        LOG_INFO("[PROVISION] Cliente HTTPS/TLS seleccionado\n");

#ifdef BUILD_ENV_PROD
        tlsClient.setCACert(TLS_CA_CERT);
#else
  #ifdef TLS_DEV_SKIP_VERIFY
        if (TLS_DEV_SKIP_VERIFY) {
            tlsClient.setInsecure();  // solo en env:dev
        } else {
            tlsClient.setCACert(TLS_CA_CERT);
        }
  #else
        tlsClient.setCACert(TLS_CA_CERT);
  #endif
#endif

        if (!http.begin(tlsClient, url)) {
            LOG_INFO("[PROVISION] Error inicializando cliente HTTPS\n");
            return ProvisioningResult::BACKEND_RETRYABLE;
        }
    } else {
        LOG_INFO("[PROVISION] Cliente HTTP plano seleccionado\n");
        if (!http.begin(plainClient, url)) {
            LOG_INFO("[PROVISION] Error inicializando cliente HTTP\n");
            return ProvisioningResult::BACKEND_RETRYABLE;
        }
    }

    http.setTimeout(HTTP_TIMEOUT_MS);
    http.addHeader("Content-Type", "application/json");

    // POST { claimToken, macAddress } — sin deviceId.
    // El dispositivo recibe su identidad real en la respuesta.
    JsonDocument reqDoc;
    reqDoc["claimToken"] = claimToken;
    reqDoc["macAddress"] = WiFi.macAddress();
    String reqBody;
    serializeJson(reqDoc, reqBody);

    const int httpCode = http.POST(reqBody);
    LOG_INFO("[PROVISION] HTTP %d\n", httpCode);

    if (httpCode != 200) {
        String errorBody;
        if (httpCode > 0) {
            errorBody = http.getString();
            LOG_VERBOSE("[PROVISION] Respuesta: %s\n", errorBody.c_str());
            if (httpCode == 401) {
                LOG_INFO("[PROVISION] Claim token invalido o expirado — genera uno nuevo\n");
            } else if (httpCode == 403) {
                LOG_INFO("[PROVISION] Dispositivo no autorizado para provisioning\n");
            } else if (httpCode == 429) {
                LOG_INFO("[PROVISION] Demasiados intentos — espera y reintenta\n");
            } else if (httpCode >= 500) {
                LOG_INFO("[PROVISION] Backend no disponible — reintenta mas tarde\n");
            } else {
                LOG_INFO("[PROVISION] Error del servidor (%d)\n", httpCode);
            }
        } else {
            LOG_INFO("[PROVISION] Error de conexion al backend (rc=%d)\n", httpCode);
        }
        http.end();
        const ProvisioningResult result = classifyHttpFailure(httpCode, errorBody.c_str());
        if (result == ProvisioningResult::BACKEND_RETRYABLE) {
            LOG_INFO("[PROVISION] Backend retryable — WiFi se conserva para reintento\n");
        } else if (result == ProvisioningResult::CLAIM_INVALID || result == ProvisioningResult::CLAIM_EXPIRED) {
            LOG_INFO("[PROVISION] Claim requiere accion del operador — WiFi se conserva\n");
        } else if (result == ProvisioningResult::RESPONSE_INVALID) {
            LOG_INFO("[PROVISION] Respuesta no provisionable — no se guardan credenciales remotas\n");
        }
        return result;
    }

    const String respBody = http.getString();
    http.end();

    JsonDocument resDoc;
    if (deserializeJson(resDoc, respBody)) {
        LOG_INFO("[PROVISION] Error parseando respuesta JSON — no provisionable\n");
        return ProvisioningResult::RESPONSE_INVALID;
    }

    const char* deviceId     = resDoc["deviceId"] | "";
    const char* mqttHost     = resDoc["mqttHost"] | "";
    const char* mqttUsername = resDoc["mqttUsername"] | "";
    const char* mqttPassword = resDoc["mqttPassword"] | "";
    const int   mqttPort     = resDoc["mqttPort"] | (int)MQTT_PORT_DEFAULT;

    if (strlen(deviceId) == 0 || strlen(mqttHost) == 0 ||
        strlen(mqttUsername) == 0 || strlen(mqttPassword) == 0) {
        LOG_INFO("[PROVISION] Respuesta incompleta del servidor — no provisionable\n");
        return ProvisioningResult::RESPONSE_INVALID;
    }

    if (strcmp(deviceId, mqttUsername) != 0) {
        LOG_INFO("[PROVISION] Identidad MQTT no coincide con deviceId — no provisionable\n");
        return ProvisioningResult::RESPONSE_INVALID;
    }

    if (isLoopbackHost(mqttHost)) {
        LOG_INFO("[PROVISION] mqttHost loopback invalido para ESP32 (%s) — no se guardan credenciales remotas\n",
                 mqttHost);
        return ProvisioningResult::RESPONSE_INVALID;
    }

    MqttCredentials creds{};
    strncpy(creds.host,     mqttHost,     sizeof(creds.host)     - 1);
    strncpy(creds.username, mqttUsername, sizeof(creds.username) - 1);
    strncpy(creds.password, mqttPassword, sizeof(creds.password) - 1);
    creds.port        = (uint16_t)mqttPort;
    creds.provisioned = true;

    if (!MqttCredStore::save(creds, 1)) {
        LOG_INFO("[PROVISION] Error guardando credenciales MQTT en NVS\n");
        return ProvisioningResult::RESPONSE_INVALID;
    }

    LOG_INFO("[PROVISION] OK — broker: %s:%d  deviceId: %s\n",
             creds.host, creds.port, creds.username);
    LOG_SENSITIVE("mqttPassword", creds.password);
    return ProvisioningResult::SUCCESS;
}

// ─── runFullSetup ─────────────────────────────────────────────────────────────

ProvisioningResult Provisioning::runFullSetup(const char* provisionUrlHint) {
    char defaultUrl[129] = {};
    ProvisionUrlStore::resolve(provisionUrlHint, defaultUrl, sizeof(defaultUrl));

    ProvisionInput input{};
    if (!SoftApServer::waitForInput(input, defaultUrl, SOFTAP_TIMEOUT_MS)) {
        LOG_INFO("[PROVISION] Portal sin resultado — abortando\n");
        return ProvisioningResult::RESPONSE_INVALID;
    }

    char resolvedUrl[129] = {};
    if (!ProvisionUrlStore::resolve(input.provisionUrl, resolvedUrl, sizeof(resolvedUrl))) {
        LOG_INFO("[PROVISION] Sin URL de backend — ingresa http://IP:3001/provision en SoftAP\n");
        return ProvisioningResult::RESPONSE_INVALID;
    }
    if (!ProvisionUrlStore::save(resolvedUrl)) {
        LOG_INFO("[PROVISION] No se pudo persistir URL de provisioning\n");
        return ProvisioningResult::RESPONSE_INVALID;
    }

    // Guardar WiFi en NVS ANTES de conectar.
    WifiConfig wifiCfg{};
    strncpy(wifiCfg.ssid,     input.wifiSsid,     sizeof(wifiCfg.ssid)     - 1);
    strncpy(wifiCfg.password, input.wifiPassword, sizeof(wifiCfg.password) - 1);

    if (!WifiCredStore::save(wifiCfg)) {
        LOG_INFO("[PROVISION] Error guardando credenciales WiFi en NVS\n");
        return ProvisioningResult::RESPONSE_INVALID;
    }

    if (!connectWifi(input.wifiSsid, input.wifiPassword)) {
        LOG_INFO("[PROVISION] WiFi incorrecto — borrando credenciales y reintentando\n");
        WifiCredStore::clear();
        return ProvisioningResult::WIFI_FAILURE;
    }

    LOG_INFO("[PROVISION] URL: %s\n", resolvedUrl);
    LOG_INFO("[PROVISION] Claim token recibido (redactado)\n");
    return callProvisionEndpointWithBackoff(input.claimToken, resolvedUrl);
}

// ─── runTokenOnly ─────────────────────────────────────────────────────────────

ProvisioningResult Provisioning::runTokenOnly(const WifiConfig& existingWifi, const char* provisionUrlHint) {
    char defaultUrl[129] = {};
    ProvisionUrlStore::resolve(provisionUrlHint, defaultUrl, sizeof(defaultUrl));

    char token[41] = {};
    char portalUrl[129] = {};

    if (!SoftApServer::waitForToken(token, sizeof(token),
                                    existingWifi.ssid,
                                    defaultUrl,
                                    portalUrl,
                                    sizeof(portalUrl),
                                    SOFTAP_TIMEOUT_MS)) {
        LOG_INFO("[PROVISION] Portal token sin resultado — abortando\n");
        return ProvisioningResult::RESPONSE_INVALID;
    }

    char resolvedUrl[129] = {};
    if (!ProvisionUrlStore::resolve(portalUrl, resolvedUrl, sizeof(resolvedUrl))) {
        LOG_INFO("[PROVISION] Sin URL de backend — ingresa http://IP:3001/provision en SoftAP\n");
        return ProvisioningResult::RESPONSE_INVALID;
    }
    ProvisionUrlStore::save(resolvedUrl);

    if (!connectWifi(existingWifi.ssid, existingWifi.password)) {
        LOG_INFO("[PROVISION] WiFi previo no conecta — borrando y volviendo al portal completo\n");
        WifiCredStore::clear();
        return ProvisioningResult::WIFI_FAILURE;
    }

    LOG_INFO("[PROVISION] URL: %s\n", resolvedUrl);
    LOG_INFO("[PROVISION] Claim token recibido (redactado)\n");
    return callProvisionEndpointWithBackoff(token, resolvedUrl);
}

OnboardingState Provisioning::stateForResult(ProvisioningResult result) {
    return stateAfterResult(result, true);
}

OnboardingState Provisioning::stateAfterResult(ProvisioningResult result, bool wifiConfigured) {
    return stateAfterProvisioningResult(result, wifiConfigured);
}

OnboardingState Provisioning::currentPersistedState() {
    const WifiConfig wifi = WifiCredStore::load();
    const MqttCredentials mqtt = MqttCredStore::load();

    if (wifi.configured && mqtt.provisioned) {
        return OnboardingState::PROVISIONED;
    }

    if (wifi.configured) {
        return OnboardingState::WIFI_SAVED_PENDING_CLAIM;
    }

    return OnboardingState::UNCONFIGURED;
}

const char* Provisioning::resultName(ProvisioningResult result) {
    return provisioningResultName(result);
}

const char* Provisioning::stateName(OnboardingState state) {
    return onboardingStateName(state);
}

ProvisioningResult Provisioning::classifyHttpFailure(int httpCode, const char* body) {
    // Transitorio: DEVICE_NOT_AUTHORIZED se mantiene como claim_invalid para
    // no abrir un estado nuevo fuera del alcance de Fase 2.
    return classifyProvisioningHttpFailure(httpCode, body);
}

uint32_t Provisioning::retryDelayMs(uint8_t attempt, uint32_t jitterMs) {
    return provisioningRetryDelayMs(attempt, jitterMs);
}

ProvisioningResult Provisioning::callProvisionEndpointWithBackoff(const char* claimToken, const char* provisionUrl) {
    uint8_t retryAttempt = 0;
    ProvisioningResult result;

    do {
        result = callProvisionEndpoint(claimToken, provisionUrl);
        if (result == ProvisioningResult::BACKEND_RETRYABLE) {
            const uint32_t waitMs = retryDelayMs(retryAttempt++, retryJitterMs());
            LOG_INFO("[PROVISION] Backend inaccesible/retryable — conservando WiFi y reintentando en %lu ms\n", (unsigned long)waitMs);
            delay(waitMs);
        }
    } while (result == ProvisioningResult::BACKEND_RETRYABLE);

    return result;
}

// ─── run — punto de entrada público ──────────────────────────────────────────

bool Provisioning::run(const char* provisionUrl) {
    WifiConfig existingWifi = WifiCredStore::load();
    ProvisioningResult result;
    OnboardingState state;

    if (existingWifi.configured) {
        // WiFi ya conocido — solo pedir nuevo token.
        // Flujo típico: provisioning anterior falló en el backend (token expirado,
        // error de red) pero el WiFi sí funcionó.
        LOG_INFO("[PROVISION] WiFi previo encontrado ('%s') — solicitando token\n",
                 existingWifi.ssid);

        do {
            result = runTokenOnly(existingWifi, provisionUrl);
            state = stateAfterResult(result, WifiCredStore::isConfigured());
            logTransition(result, state);

            if (requiresNewClaimToken(result)) {
                LOG_INFO("[PROVISION] Token rechazado o expirado — vuelve al portal para ingresar uno nuevo\n");
                existingWifi = WifiCredStore::load();
                if (!existingWifi.configured) {
                    return false;
                }
            }
        } while (requiresNewClaimToken(result));

        return result == ProvisioningResult::SUCCESS;
    }

    // Primera vez o WiFi fue borrado — flujo completo.
    LOG_INFO("[PROVISION] Sin WiFi previo — iniciando provisioning completo\n");
    result = runFullSetup(provisionUrl);
    state = stateAfterResult(result, WifiCredStore::isConfigured());
    logTransition(result, state);

    while (requiresNewClaimToken(result) && WifiCredStore::isConfigured()) {
        LOG_INFO("[PROVISION] WiFi conservado — vuelve al portal para ingresar un token nuevo\n");
        existingWifi = WifiCredStore::load();
        result = runTokenOnly(existingWifi, provisionUrl);
        state = stateAfterResult(result, WifiCredStore::isConfigured());
        logTransition(result, state);
    }

    return result == ProvisioningResult::SUCCESS;
}
