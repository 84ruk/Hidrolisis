#include "SoftApServer.h"
#include "../config.h"
#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <ctype.h>
#include <string.h>

// ─── Constantes ───────────────────────────────────────────────────────────────
static constexpr uint8_t  DNS_PORT        = 53;
static constexpr uint8_t  TOKEN_LEGACY    = 8;
static constexpr uint8_t  TOKEN_V0_SIGNED = 25;  // RAW8.HEX16
static constexpr uint8_t  TOKEN_V1_LEN    = 34;  // "v1." + RAW8 + "." + SIG22
static constexpr uint8_t  TOKEN_MAX       = 40;  // F3A SoftAP limit

static const IPAddress    AP_IP(192, 168, 4, 1);
static const IPAddress    AP_MASK(255, 255, 255, 0);

// ─── Estado compartido ────────────────────────────────────────────────────────
static WebServer  _server(80);
static DNSServer  _dns;

static bool  _inputReceived                = false;
static char  _receivedSsid[33]             = {};
static char  _receivedWifiPass[65]         = {};
static char  _receivedToken[TOKEN_MAX + 1] = {};
static char  _receivedProvisionUrl[129]    = {};
static char  _defaultProvisionUrl[129]     = {};
static bool  _showError                    = false;
static const char* _errorMessage           = nullptr;

static char  _deviceMac[18]  = {};
static char  _knownSsid[33]  = {};

// ─── HTML compartido ──────────────────────────────────────────────────────────
static const char HTML_HEAD[] PROGMEM = R"rawhtml(<!DOCTYPE html>
<html lang="es"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Configurar Reactor</title>
<style>
*{box-sizing:border-box}
body{font-family:sans-serif;background:#1a1a2e;color:#eee;
     display:flex;justify-content:center;align-items:center;
     min-height:100vh;margin:0;padding:1rem}
.card{background:#16213e;border-radius:8px;padding:2rem;max-width:360px;width:100%}
h1{font-size:1.1rem;margin:0 0 .3rem;color:#4fc3f7;text-align:center}
.sub{font-size:.82rem;color:#aaa;margin:.3rem 0 1.4rem;text-align:center}
label{display:block;font-size:.85rem;color:#ccc;margin:.9rem 0 .3rem}
input{width:100%;padding:.65rem .75rem;font-size:.95rem;
      border:1px solid #333;border-radius:4px;
      background:#0d0d2b;color:#fff;outline:none}
input:focus{border-color:#4fc3f7}
button{width:100%;padding:.75rem;margin-top:1.2rem;background:#0277bd;
       color:#fff;border:none;border-radius:4px;font-size:1rem;cursor:pointer}
button:active{background:#01579b}
.error{background:#b71c1c;border-radius:4px;padding:.5rem .75rem;
       margin-bottom:1rem;font-size:.83rem}
.wifi-info{background:#0d1b2a;border-radius:4px;padding:.6rem .75rem;
           margin:.5rem 0 .5rem;font-size:.85rem}
.wifi-ssid{color:#4fc3f7;font-weight:bold}
.hint{font-size:.75rem;color:#555;margin-top:.25rem}
.mac-footer{font-size:.72rem;color:#444;margin-top:1.5rem;text-align:center}
</style></head><body><div class="card">)rawhtml";

static const char HTML_FOOT[] PROGMEM = R"rawhtml(</div></body></html>)rawhtml";

static bool isValidClaimToken(const String& token) {
    const size_t len = token.length();
    if (len == 0 || len > TOKEN_MAX) return false;

    // legacy RAW8
    if (len == TOKEN_LEGACY) {
        for (size_t i = 0; i < len; i++) {
            if (!isAlphaNumeric(token[i])) return false;
        }
        return true;
    }

    // v1: v1.RAW8.Base64URL22 — no uppercasing; signature case-sensitive
    if (len == TOKEN_V1_LEN && token.startsWith("v1.") && token[11] == '.') {
        for (size_t i = 3; i < 11; i++) {
            const char c = token[i];
            if (!((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z'))) return false;
        }
        for (size_t i = 12; i < TOKEN_V1_LEN; i++) {
            const char c = token[i];
            if (!((c >= '0' && c <= '9') ||
                  (c >= 'A' && c <= 'Z') ||
                  (c >= 'a' && c <= 'z') ||
                  c == '-' || c == '_')) {
                return false;
            }
        }
        return true;
    }

    // v0: RAW8.HEX16
    if (len == TOKEN_V0_SIGNED && token[TOKEN_LEGACY] == '.') {
        for (size_t i = 0; i < TOKEN_LEGACY; i++) {
            if (!isAlphaNumeric(token[i])) return false;
        }
        for (size_t i = TOKEN_LEGACY + 1; i < TOKEN_V0_SIGNED; i++) {
            const char c = token[i];
            if (!((c >= '0' && c <= '9') || (c >= 'A' && c <= 'F') || (c >= 'a' && c <= 'f'))) {
                return false;
            }
        }
        return true;
    }
    return false;
}

static bool isValidProvisionUrl(const String& url) {
    if (url.length() < 12 || url.length() > 128) return false;
#ifdef BUILD_ENV_PROD
    return url.startsWith("https://");
#else
    return url.startsWith("http://") || url.startsWith("https://");
#endif
}

static void handleCaptiveRedirect() {
    _server.sendHeader(F("Location"), F("http://192.168.4.1/"));
    _server.send(302);
}

static void appendProvisionUrlField(String& html, bool required) {
    html += F("<label>URL del backend (provision)</label>"
              "<input name='provisionUrl' maxlength='128' autocomplete='off' "
              "spellcheck='false' placeholder='http://192.168.0.15:3001/provision'");
    if (required) html += F(" required");
    if (_defaultProvisionUrl[0] != '\0') {
        html += F(" value='");
        html += _defaultProvisionUrl;
        html += F("'");
    }
    html += F(">"
              "<p class='hint'>IP LAN de tu PC donde corre el backend. "
              "Ej: http://192.168.0.15:3001/provision</p>");
}

// ─────────────────────────────────────────────────────────────────────────────
// MODO COMPLETO
// ─────────────────────────────────────────────────────────────────────────────

static void handleRootFull() {
    String html = FPSTR(HTML_HEAD);
    html += F("<h1>Configurar Reactor</h1>");
    html += F("<p class='sub'>WiFi, token del panel y URL del backend.</p>");

    if (_showError && _errorMessage) {
        html += F("<div class='error'>");
        html += _errorMessage;
        html += F("</div>");
        _showError    = false;
        _errorMessage = nullptr;
    }

    html += F("<form method='POST' action='/provision'>"
               "<label>Red WiFi (SSID)</label>"
              "<input name='wifiSsid' maxlength='32' autocomplete='off' "
               "spellcheck='false' required placeholder='NombreDeLaRed'>"
               "<label>Contraseña WiFi</label>"
              "<input name='wifiPassword' type='password' maxlength='64' "
               "autocomplete='off' required placeholder='••••••••'>"
               "<p class='hint'>Déjala en blanco si la red es abierta</p>"
               "<label>Token de provisioning</label>"
              "<input name='claimToken' maxlength='40' "
               "placeholder='XXXXXXXX o firmado' autocomplete='off' "
               "spellcheck='false' required>"
              "<p class='hint'>8 caracteres, o token firmado del panel admin</p>");
    appendProvisionUrlField(html, true);
    html += F("<button type='submit'>Conectar y configurar</button>"
              "</form>");

    html += F("<p class='mac-footer'>MAC del dispositivo: ");
    html += _deviceMac;
    html += F("</p>");
    html += FPSTR(HTML_FOOT);
    _server.send(200, F("text/html"), html);
}

static void handleProvisionFull() {
    if (!_server.hasArg(F("wifiSsid")) ||
        !_server.hasArg(F("wifiPassword")) ||
        !_server.hasArg(F("claimToken")) ||
        !_server.hasArg(F("provisionUrl"))) {
        _server.sendHeader(F("Location"), F("/"));
        _server.send(302);
        return;
    }

    String ssid     = _server.arg(F("wifiSsid"));
    String wifipass = _server.arg(F("wifiPassword"));
    String token    = _server.arg(F("claimToken"));
    String provUrl  = _server.arg(F("provisionUrl"));

    ssid.trim();
    token.trim();
    // No toUpperCase del wire — firma v1 Base64URL es case-sensitive (F3A).
    provUrl.trim();

    if (ssid.length() == 0 || ssid.length() > 32) {
        _showError = true;
        _errorMessage = "SSID inválido (1–32 caracteres).";
        _server.sendHeader(F("Location"), F("/"));
        _server.send(302);
        return;
    }

    if (wifipass.length() > 64) {
        _showError = true;
        _errorMessage = "Contraseña WiFi demasiado larga (máx. 64 caracteres).";
        _server.sendHeader(F("Location"), F("/"));
        _server.send(302);
        return;
    }

    if (!isValidClaimToken(token)) {
        _showError = true;
        _errorMessage = "Token inválido — legacy 8, v0 firmado o v1 del panel.";
        _server.sendHeader(F("Location"), F("/"));
        _server.send(302);
        return;
    }

    if (!isValidProvisionUrl(provUrl)) {
        _showError = true;
        _errorMessage = "URL inválida — usa http://IP:3001/provision";
        _server.sendHeader(F("Location"), F("/"));
        _server.send(302);
        return;
    }

    strncpy(_receivedSsid,         ssid.c_str(),     sizeof(_receivedSsid) - 1);
    strncpy(_receivedWifiPass,     wifipass.c_str(), sizeof(_receivedWifiPass) - 1);
    strncpy(_receivedToken,        token.c_str(),    sizeof(_receivedToken) - 1);
    strncpy(_receivedProvisionUrl, provUrl.c_str(),  sizeof(_receivedProvisionUrl) - 1);
    _receivedSsid[sizeof(_receivedSsid) - 1]                 = '\0';
    _receivedWifiPass[sizeof(_receivedWifiPass) - 1]         = '\0';
    _receivedToken[sizeof(_receivedToken) - 1]               = '\0';
    _receivedProvisionUrl[sizeof(_receivedProvisionUrl) - 1] = '\0';

    String html = FPSTR(HTML_HEAD);
    html += F("<h1>Datos recibidos</h1>"
              "<p class='sub'>El dispositivo se está conectando a tu red WiFi "
              "y contactando al servidor.<br><br>"
              "Este proceso toma unos segundos.<br>"
              "Puedes cerrar esta página.</p>");
    html += F("<p class='mac-footer'>MAC del dispositivo: ");
    html += _deviceMac;
    html += F("</p>");
    html += FPSTR(HTML_FOOT);
    _server.send(200, F("text/html"), html);

    _inputReceived = true;
}

// ─────────────────────────────────────────────────────────────────────────────
// MODO TOKEN
// ─────────────────────────────────────────────────────────────────────────────

static void handleRootToken() {
    String html = FPSTR(HTML_HEAD);
    html += F("<h1>Nuevo token de provisioning</h1>");
    html += F("<p class='sub'>Tu red WiFi ya está configurada:</p>");

    html += F("<div class='wifi-info'><span class='wifi-ssid'>");
    html += _knownSsid;
    html += F("</span></div>");

    if (_showError && _errorMessage) {
        html += F("<div class='error'>");
        html += _errorMessage;
        html += F("</div>");
        _showError    = false;
        _errorMessage = nullptr;
    }

    html += F("<form method='POST' action='/provision'>"
               "<label>Token de provisioning</label>"
              "<input name='claimToken' maxlength='40' "
               "placeholder='XXXXXXXX o firmado' autocomplete='off' "
               "spellcheck='false' required>"
              "<p class='hint'>Genera un nuevo token en el panel de administración</p>");
    appendProvisionUrlField(html, true);
    html += F("<button type='submit'>Provisionar</button>"
              "</form>"
              "<p class='hint' style='margin-top:1rem;text-align:center'>"
              "¿Cambió la red WiFi? Haz factory reset del dispositivo.</p>");

    html += F("<p class='mac-footer'>MAC del dispositivo: ");
    html += _deviceMac;
    html += F("</p>");
    html += FPSTR(HTML_FOOT);
    _server.send(200, F("text/html"), html);
}

static void handleProvisionToken() {
    if (!_server.hasArg(F("claimToken")) || !_server.hasArg(F("provisionUrl"))) {
        _server.sendHeader(F("Location"), F("/"));
        _server.send(302);
        return;
    }

    String token   = _server.arg(F("claimToken"));
    String provUrl = _server.arg(F("provisionUrl"));
    token.trim();
    // No toUpperCase del wire — firma v1 Base64URL es case-sensitive (F3A).
    provUrl.trim();

    if (!isValidClaimToken(token)) {
        _showError = true;
        _errorMessage = "Token inválido — legacy 8, v0 firmado o v1 del panel.";
        _server.sendHeader(F("Location"), F("/"));
        _server.send(302);
        return;
    }

    if (!isValidProvisionUrl(provUrl)) {
        _showError = true;
        _errorMessage = "URL inválida — usa http://IP:3001/provision";
        _server.sendHeader(F("Location"), F("/"));
        _server.send(302);
        return;
    }

    strncpy(_receivedToken,        token.c_str(),   sizeof(_receivedToken) - 1);
    strncpy(_receivedProvisionUrl, provUrl.c_str(), sizeof(_receivedProvisionUrl) - 1);
    _receivedToken[sizeof(_receivedToken) - 1]               = '\0';
    _receivedProvisionUrl[sizeof(_receivedProvisionUrl) - 1] = '\0';

    String html = FPSTR(HTML_HEAD);
    html += F("<h1>Token recibido</h1>"
              "<p class='sub'>El dispositivo está contactando al servidor.<br><br>"
              "Este proceso toma unos segundos.<br>"
              "Puedes cerrar esta página.</p>");
    html += F("<p class='mac-footer'>MAC del dispositivo: ");
    html += _deviceMac;
    html += F("</p>");
    html += FPSTR(HTML_FOOT);
    _server.send(200, F("text/html"), html);

    _inputReceived = true;
}

// ─── Infraestructura ──────────────────────────────────────────────────────────

String SoftApServer::buildSsid() {
    uint8_t mac[6];
    WiFi.macAddress(mac);
    char ssid[24];
    snprintf(ssid, sizeof(ssid), "reactor-setup-%02X%02X", mac[4], mac[5]);
    return String(ssid);
}

String SoftApServer::startAp() {
    String mac = WiFi.macAddress();
    strncpy(_deviceMac, mac.c_str(), sizeof(_deviceMac) - 1);
    _deviceMac[sizeof(_deviceMac) - 1] = '\0';

    const String apSsid = buildSsid();
    LOG_INFO("[SOFTAP] SSID: %s  MAC: %s\n", apSsid.c_str(), _deviceMac);

    WiFi.mode(WIFI_AP);
    WiFi.softAPConfig(AP_IP, AP_IP, AP_MASK);
    WiFi.softAP(apSsid.c_str(), SOFTAP_PASSWORD);
    delay(500);

    LOG_INFO("[SOFTAP] IP: 192.168.4.1 — esperando operador...\n");

    _dns.setErrorReplyCode(DNSReplyCode::NoError);
    _dns.start(DNS_PORT, "*", AP_IP);

    return apSsid;
}

void SoftApServer::stopAp() {
    _server.stop();
    _dns.stop();
    WiFi.softAPdisconnect(true);
    WiFi.mode(WIFI_STA);
}

static void registerCaptiveRoutes() {
    _server.on(F("/hotspot-detect.html"),       HTTP_GET,  handleCaptiveRedirect);
    _server.on(F("/library/test/success.html"), HTTP_GET,  handleCaptiveRedirect);
    _server.on(F("/generate_204"),              HTTP_GET,  handleCaptiveRedirect);
    _server.on(F("/ncsi.txt"),                  HTTP_GET,  handleCaptiveRedirect);
    _server.on(F("/connecttest.txt"),           HTTP_GET,  handleCaptiveRedirect);
    _server.onNotFound(handleCaptiveRedirect);
}

static void runLoop(uint32_t timeoutMs) {
    const unsigned long deadline = (timeoutMs > 0) ? (millis() + timeoutMs) : 0UL;
    while (!_inputReceived) {
        if (deadline > 0 && millis() > deadline) {
            LOG_INFO("[SOFTAP] Timeout — sin datos recibidos\n");
            break;
        }
        _dns.processNextRequest();
        _server.handleClient();
        delay(5);
    }
}

static void setDefaultUrl(const char* defaultProvisionUrl) {
    memset(_defaultProvisionUrl, 0, sizeof(_defaultProvisionUrl));
    if (defaultProvisionUrl && defaultProvisionUrl[0] != '\0') {
        strncpy(_defaultProvisionUrl, defaultProvisionUrl, sizeof(_defaultProvisionUrl) - 1);
    }
}

bool SoftApServer::waitForInput(ProvisionInput& out,
                                const char* defaultProvisionUrl,
                                uint32_t timeoutMs) {
    _inputReceived  = false;
    _showError      = false;
    _errorMessage   = nullptr;
    memset(_receivedSsid,         0, sizeof(_receivedSsid));
    memset(_receivedWifiPass,     0, sizeof(_receivedWifiPass));
    memset(_receivedToken,        0, sizeof(_receivedToken));
    memset(_receivedProvisionUrl, 0, sizeof(_receivedProvisionUrl));
    memset(_deviceMac,            0, sizeof(_deviceMac));
    setDefaultUrl(defaultProvisionUrl);

    startAp();

    _server.on(F("/"),          HTTP_GET,  handleRootFull);
    _server.on(F("/provision"), HTTP_POST, handleProvisionFull);
    registerCaptiveRoutes();
    _server.begin();

    runLoop(timeoutMs);
    stopAp();

    if (!_inputReceived) return false;

    strncpy(out.wifiSsid,     _receivedSsid,         sizeof(out.wifiSsid) - 1);
    strncpy(out.wifiPassword, _receivedWifiPass,     sizeof(out.wifiPassword) - 1);
    strncpy(out.claimToken,   _receivedToken,        sizeof(out.claimToken) - 1);
    strncpy(out.provisionUrl, _receivedProvisionUrl, sizeof(out.provisionUrl) - 1);
    out.wifiSsid[sizeof(out.wifiSsid) - 1]         = '\0';
    out.wifiPassword[sizeof(out.wifiPassword) - 1] = '\0';
    out.claimToken[sizeof(out.claimToken) - 1]     = '\0';
    out.provisionUrl[sizeof(out.provisionUrl) - 1] = '\0';

    LOG_INFO("[SOFTAP] Datos recibidos — SSID: %s URL: %s\n",
             out.wifiSsid, out.provisionUrl);
    LOG_INFO("[SOFTAP] Claim token recibido (redactado)\n");
    return true;
}

bool SoftApServer::waitForToken(char* outToken, size_t tokenLen,
                                const char* configuredSsid,
                                const char* defaultProvisionUrl,
                                char* outProvisionUrl,
                                size_t outProvisionUrlLen,
                                uint32_t timeoutMs) {
    if (tokenLen < TOKEN_MAX + 1) return false;

    _inputReceived  = false;
    _showError      = false;
    _errorMessage   = nullptr;
    memset(_receivedToken,        0, sizeof(_receivedToken));
    memset(_receivedProvisionUrl, 0, sizeof(_receivedProvisionUrl));
    memset(_deviceMac,            0, sizeof(_deviceMac));
    setDefaultUrl(defaultProvisionUrl);

    strncpy(_knownSsid, configuredSsid ? configuredSsid : "", sizeof(_knownSsid) - 1);
    _knownSsid[sizeof(_knownSsid) - 1] = '\0';

    startAp();

    _server.on(F("/"),          HTTP_GET,  handleRootToken);
    _server.on(F("/provision"), HTTP_POST, handleProvisionToken);
    registerCaptiveRoutes();
    _server.begin();

    runLoop(timeoutMs);
    stopAp();

    if (!_inputReceived) return false;

    strncpy(outToken, _receivedToken, tokenLen - 1);
    outToken[tokenLen - 1] = '\0';

    if (outProvisionUrl && outProvisionUrlLen > 0) {
        strncpy(outProvisionUrl, _receivedProvisionUrl, outProvisionUrlLen - 1);
        outProvisionUrl[outProvisionUrlLen - 1] = '\0';
    }

    LOG_INFO("[SOFTAP] Token recibido (re-provisioning) URL: %s\n",
             _receivedProvisionUrl);
    LOG_INFO("[SOFTAP] Claim token recibido (redactado)\n");
    return true;
}
