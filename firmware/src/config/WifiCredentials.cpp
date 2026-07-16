#include "WifiCredentials.h"
#include "../config.h"
#include <Preferences.h>

WifiConfig WifiCredStore::load() {
    WifiConfig out{};
    out.configured = false;

    Preferences p;
    p.begin(NS, true);  // read-only

    if (!p.getBool(KEY_CFG, false)) {
        p.end();
        LOG_INFO("[WIFI-NVS] Sin credenciales WiFi en NVS — se requiere provisioning\n");
        return out;
    }

    p.getString(KEY_SSID, out.ssid,     sizeof(out.ssid));
    p.getString(KEY_PASS, out.password, sizeof(out.password));
    out.configured = true;

    p.end();
    LOG_INFO("[WIFI-NVS] Credenciales WiFi cargadas — SSID: %s\n", out.ssid);
    return out;
}

bool WifiCredStore::save(const WifiConfig& cfg) {
    Preferences p;
    p.begin(NS, false);  // read-write

    // Paso 1: invalidar antes de escribir (protege contra corte de energía parcial)
    p.putBool(KEY_CFG, false);

    // Paso 2: escribir campos
    p.putString(KEY_SSID, cfg.ssid);
    p.putString(KEY_PASS, cfg.password);

    // Paso 3: marcar como válido — SIEMPRE AL FINAL
    p.putBool(KEY_CFG, true);

    p.end();
    LOG_INFO("[WIFI-NVS] Credenciales WiFi guardadas — SSID: %s\n", cfg.ssid);
    return true;
}

void WifiCredStore::clear() {
    Preferences p;
    p.begin(NS, false);
    p.clear();
    p.end();
    LOG_INFO("[WIFI-NVS] Credenciales WiFi borradas de NVS\n");
}

bool WifiCredStore::isConfigured() {
    Preferences p;
    p.begin(NS, true);
    const bool ok = p.getBool(KEY_CFG, false);
    p.end();
    return ok;
}
