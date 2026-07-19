#include "OtaRemoteConfirmStore.h"
#include "../config.h"
#include <Preferences.h>
#include <cstring>

OtaRemotePending OtaRemoteConfirmStore::load() {
    OtaRemotePending out{};
    out.kind = OtaRemotePendingKind::None;
    out.updateId[0] = '\0';

    Preferences p;
    if (!p.begin(NS, true)) {
        return out;
    }
    if (!p.getBool(KEY_OK, false)) {
        p.end();
        return out;
    }

    const uint8_t kindRaw = p.getUChar(KEY_KIND, 0);
    p.getString(KEY_UID, out.updateId, sizeof(out.updateId));
    p.end();

    if (out.updateId[0] == '\0') {
        return out;
    }
    if (kindRaw == static_cast<uint8_t>(OtaRemotePendingKind::BootConfirmed)) {
        out.kind = OtaRemotePendingKind::BootConfirmed;
    } else if (kindRaw == static_cast<uint8_t>(OtaRemotePendingKind::RolledBack)) {
        out.kind = OtaRemotePendingKind::RolledBack;
    }
    return out;
}

bool OtaRemoteConfirmStore::saveBootConfirmed(const char* updateId) {
    if (updateId == nullptr || updateId[0] == '\0') {
        return false;
    }
    if (strlen(updateId) >= sizeof(OtaRemotePending::updateId)) {
        LOG_INFO("[OTA] updateId demasiado largo para NVS remoto — omitido\n");
        return false;
    }

    Preferences p;
    if (!p.begin(NS, false)) {
        return false;
    }
    p.putBool(KEY_OK, false);
    p.putUChar(KEY_KIND, static_cast<uint8_t>(OtaRemotePendingKind::BootConfirmed));
    p.putString(KEY_UID, updateId);
    p.putBool(KEY_OK, true);
    p.end();
    LOG_INFO("[OTA] NVS: pendiente confirm remota updateId=%.8s...\n", updateId);
    return true;
}

bool OtaRemoteConfirmStore::saveRolledBack(const char* updateId) {
    if (updateId == nullptr || updateId[0] == '\0') {
        return false;
    }
    if (strlen(updateId) >= sizeof(OtaRemotePending::updateId)) {
        LOG_INFO("[OTA] updateId demasiado largo para NVS remoto — omitido\n");
        return false;
    }

    Preferences p;
    if (!p.begin(NS, false)) {
        return false;
    }
    p.putBool(KEY_OK, false);
    p.putUChar(KEY_KIND, static_cast<uint8_t>(OtaRemotePendingKind::RolledBack));
    p.putString(KEY_UID, updateId);
    p.putBool(KEY_OK, true);
    p.end();
    LOG_INFO("[OTA] NVS: pendiente informe rolled_back updateId=%.8s...\n", updateId);
    return true;
}

void OtaRemoteConfirmStore::clear() {
    Preferences p;
    if (!p.begin(NS, false)) {
        return;
    }
    p.clear();
    p.end();
}
