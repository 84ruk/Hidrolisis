#pragma once

// ─── Límites absolutos de seguridad del hardware ──────────────────────────────
//
// IMPORTANTE: Estos valores están hardcoded en firmware y NO pueden ser
// modificados remotamente. Si la configuración recibida por MQTT los viola,
// el firmware la rechaza y publica un ACK con status "rejected".
//
// Representan los límites físicos seguros del hardware instalado.
// Solo cambian con una nueva versión de firmware.
//
// NO mover estos valores a config.h ni a RuntimeConfig.

#define FIRMWARE_SAFE_TEMP_MAX_C       105.0f  // Límite físico del calentador/reactor
#define FIRMWARE_SAFE_PH_MIN             0.5f  // Límite inferior del sensor Atlas EZO-pH
#define FIRMWARE_SAFE_PH_MAX            13.5f  // Límite superior del sensor Atlas EZO-pH
#define FIRMWARE_SAFE_PUMP_ML_MAX        5.0f  // Máximo volumen por pulso de la bomba
#define FIRMWARE_SAFE_TELEMETRY_MIN_MS  1000   // Mínimo intervalo entre lecturas (1 segundo)
