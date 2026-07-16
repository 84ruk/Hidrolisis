#include "ProvisionUrlStore.h"
#include "../config.h"
#include <Preferences.h>
#include <string.h>

static bool isHttpUrl(const char* url) {
    if (!url || url[0] == '\0') return false;
    return (strncmp(url, "http://", 7) == 0) || (strncmp(url, "https://", 8) == 0);
}

ProvisionUrlConfig ProvisionUrlStore::load() {
    ProvisionUrlConfig out{};
    out.configured = false;
    out.url[0] = '\0';

    Preferences p;
    p.begin(NS, true);
    if (!p.getBool(KEY_CFG, false)) {
        p.end();
        return out;
    }
    p.getString(KEY_URL, out.url, sizeof(out.url));
    out.configured = isHttpUrl(out.url);
    p.end();
    return out;
}

bool ProvisionUrlStore::save(const char* url) {
    if (!isHttpUrl(url) || strlen(url) >= sizeof(ProvisionUrlConfig::url)) {
        LOG_INFO("[PROVURL-NVS] URL inválida — no se guarda\n");
        return false;
    }

    Preferences p;
    p.begin(NS, false);
    p.putBool(KEY_CFG, false);
    p.putString(KEY_URL, url);
    p.putBool(KEY_CFG, true);
    p.end();
    LOG_INFO("[PROVURL-NVS] URL de provisioning guardada\n");
    return true;
}

void ProvisionUrlStore::clear() {
    Preferences p;
    p.begin(NS, false);
    p.clear();
    p.end();
    LOG_INFO("[PROVURL-NVS] URL de provisioning borrada\n");
}

bool ProvisionUrlStore::isConfigured() {
    return load().configured;
}

bool ProvisionUrlStore::resolve(const char* candidate, char* out, size_t outLen) {
    if (!out || outLen < 8) return false;
    out[0] = '\0';

    if (candidate && isHttpUrl(candidate)) {
        strncpy(out, candidate, outLen - 1);
        out[outLen - 1] = '\0';
        return true;
    }

    const ProvisionUrlConfig stored = load();
    if (stored.configured) {
        strncpy(out, stored.url, outLen - 1);
        out[outLen - 1] = '\0';
        return true;
    }

#ifdef PROVISION_URL
    if (isHttpUrl(PROVISION_URL)) {
        strncpy(out, PROVISION_URL, outLen - 1);
        out[outLen - 1] = '\0';
        return true;
    }
#endif

    return false;
}
