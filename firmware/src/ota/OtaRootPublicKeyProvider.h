#pragma once

/**
 * Proveedor de raíz pública OTA (023-B2a).
 *
 * - lab_ota_signed (OTA_LAB_SIGNED): OtaRootPublicKey.lab.h (gitignored; -I).
 * - BUILD_ENV_PROD sin OTA_PROD_SIGNED: OTA firmada deshabilitada (fail-closed).
 * - BUILD_ENV_PROD + OTA_PROD_SIGNED: OtaRootPublicKey.prod.h (explícita; no golden).
 * - dev / native / resto: OtaRootPublicKey.h (golden TEST del repo).
 *
 * OtaManager.cpp incluye solo este provider — nunca OtaRootPublicKey.h directo.
 */

#if defined(OTA_LAB_SIGNED)
  #include <OtaRootPublicKey.lab.h>
#elif defined(BUILD_ENV_PROD)
  #if defined(OTA_PROD_SIGNED)
    #include <OtaRootPublicKey.prod.h>
  #else
    /* Golden TEST prohibida en prod. Habilitar OTA firmada solo con clave prod. */
    #define OTA_SIGNED_MANIFEST_DISABLED 1
  #endif
#else
  #include "OtaRootPublicKey.h"
#endif
