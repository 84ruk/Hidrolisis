#pragma once
#include "../config/WifiCredentials.h"
#include "ProvisioningPolicy.h"

/**
 * Módulo de provisioning del dispositivo.
 *
 * Dos modos según el estado del NVS al arrancar:
 *
 *   SIN WiFi en NVS → FLUJO COMPLETO:
 *     Portal SoftAP con 3 campos: SSID + contraseña WiFi + token.
 *     Guarda WiFi en NVS → conecta → llama backend → guarda credenciales MQTT.
 *     Si WiFi falla: borra WiFi del NVS y reinicia en flujo completo.
 *     Si backend falla: conserva WiFi (funciona) → reinicia en flujo token.
 *
 *   CON WiFi en NVS pero sin MQTT → FLUJO TOKEN TRANSITORIO:
 *     Portal SoftAP con 1 campo: solo claimToken (muestra SSID conocido).
 *     Conecta con WiFi existente → llama backend → guarda credenciales MQTT.
 *     Si WiFi ya no funciona: borra WiFi → reinicia en flujo completo.
 *     Si backend falla: conserva WiFi → reinicia en flujo token.
 *
 * Esta distinción mejora la UX: el operador no necesita reingresar las
 * credenciales WiFi si solo falló el token (expirado, etc.).
 *
 * Garantías:
 *   - El token es de uso único: el backend lo invalida al consumirlo.
 *   - El deviceId del dispositivo viene del backend en el campo `deviceId`.
 *   - WiFi y credenciales remotas se guardan en NVS por stores separados.
 *   - El estado provisioned solo se deriva si WiFi y credenciales remotas existen.
 */
class Provisioning {
public:
    /**
     * Ejecuta el flujo de provisioning apropiado según el estado del NVS.
     *
     * @param provisionUrl URL del endpoint (ej. "https://api.host.com/provision")
     * @return true si las credenciales MQTT fueron obtenidas y guardadas en NVS.
     */
    static bool run(const char* provisionUrl);

    /** Mapea cada resultado interno al estado de onboarding esperado. */
    static OnboardingState stateForResult(ProvisioningResult result);

    /** Mapea cada resultado considerando si WiFi quedo efectivamente persistida. */
    static OnboardingState stateAfterResult(ProvisioningResult result, bool wifiConfigured);

    /** Nombres estables para logs operativos y pruebas nativas futuras. */
    static const char* resultName(ProvisioningResult result);
    static const char* stateName(OnboardingState state);

    /** Estado persistido derivado de stores separados WiFi + credenciales remotas. */
    static OnboardingState currentPersistedState();

    /** Clasifica errores HTTP/backend usando el cuerpo JSON de error si existe. */
    static ProvisioningResult classifyHttpFailure(int httpCode, const char* body);

    /** Calcula backoff exponencial acotado con jitter pequeño. attempt empieza en 0. */
    static uint32_t retryDelayMs(uint8_t attempt, uint32_t jitterMs);

private:
    /**
     * Flujo completo: recoge WiFi + token del portal, guarda WiFi, conecta, llama backend.
     * Si el WiFi falla: borra las credenciales WiFi del NVS.
     * Si el backend falla: conserva el WiFi (funciona) para el próximo intento.
     */
    static ProvisioningResult runFullSetup(const char* provisionUrl);

    /**
     * Flujo token: usa WiFi existente, recoge solo el token del portal, llama backend.
     * Si el WiFi ya no conecta: borra las credenciales WiFi del NVS.
     * Si el backend falla: conserva el WiFi (funciona) para el próximo intento.
     */
    static ProvisioningResult runTokenOnly(const WifiConfig& existingWifi, const char* provisionUrl);

    /**
     * Conecta al WiFi especificado y bloquea hasta obtener IP o timeout.
     * @return true si la conexión fue exitosa.
     */
    static bool connectWifi(const char* ssid, const char* password);

    /**
     * Llama a POST provisionUrl con { claimToken, macAddress }.
     * Si el servidor responde 200, guarda las credenciales MQTT en NVS.
     * El deviceId del dispositivo viene como campo `deviceId` del response.
     * @return resultado clasificado del intento de provisioning.
     */
    static ProvisioningResult callProvisionEndpoint(const char* claimToken, const char* provisionUrl);

    /** Llama al backend y reintenta solo errores retryable, conservando WiFi y token en memoria. */
    static ProvisioningResult callProvisionEndpointWithBackoff(const char* claimToken, const char* provisionUrl);

};
