#!/usr/bin/env node
/**
 * send-config-ack.js — Envía un ACK de configuración MQTT.
 *
 * Uso:
 *   node scripts/send-config-ack.js --device reactor-001 --version 3 --status applied
 *   node scripts/send-config-ack.js --device reactor-001 --version 3 --status applied --hash <sha256>
 *   node scripts/send-config-ack.js --device reactor-001 --config ./config.json --status applied
 *
 * Si se pasa --config, se calcula configHash con el mismo orden de campos que el backend.
 */

const mqtt = require('mqtt');
const fs = require('fs');
const crypto = require('crypto');

const args = process.argv.slice(2);
const getArg = (flag, def) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : def;
};

const BROKER_URL = getArg('--broker', process.env.MQTT_BROKER_URL || 'mqtt://localhost:1883');
const DEVICE_ID = getArg('--device', 'reactor-001');
const STATUS = getArg('--status', 'applied');
const VERSION = getArg('--version', null);
const HASH = getArg('--hash', null);
const CONFIG_PATH = getArg('--config', null);
const REASON = getArg('--reason', null);
const REJECTED_FIELDS = getArg('--rejectedFields', null);
const FIRMWARE = getArg('--firmware', null);

const VALID_STATUS = ['applied', 'rejected', 'already_applied'];
const status = VALID_STATUS.includes(STATUS) ? STATUS : 'applied';

function loadConfig(path) {
  const raw = fs.readFileSync(path, 'utf-8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid config JSON');
  }
  return parsed;
}

function buildConfigData(input, deviceId, version) {
  const cfg = input || {};
  const configVersion = version != null ? Number(version) : Number(cfg.configVersion);
  if (!configVersion || Number.isNaN(configVersion)) {
    throw new Error('configVersion is required to compute hash');
  }
  return {
    deviceId: deviceId,
    configVersion,
    shuntOhms: Number(cfg.shuntOhms),
    adsChannel: Number(cfg.adsChannel),
    tempRangeMin: Number(cfg.tempRangeMin),
    tempRangeMax: Number(cfg.tempRangeMax),
    pumpMlPerStep: Number(cfg.pumpMlPerStep),
    telemetryIntervalMs: Number(cfg.telemetryIntervalMs),
    safetyTempMaxC: Number(cfg.safetyTempMaxC),
    pumpMaxPulsesHour: Number(cfg.pumpMaxPulsesHour),
    defaultTargetTempC: Number(cfg.defaultTargetTempC),
    defaultPhMin: Number(cfg.defaultPhMin),
    defaultPhMax: Number(cfg.defaultPhMax),
    defaultReactionMin: Number(cfg.defaultReactionMin),
    defaultInactivationTempC: Number(cfg.defaultInactivationTempC),
    defaultInactivationMin: Number(cfg.defaultInactivationMin),
  };
}

function computeHash(configData) {
  const json = JSON.stringify(configData);
  return crypto.createHash('sha256').update(json).digest('hex');
}

let configHash = HASH;
let configVersion = VERSION ? Number(VERSION) : null;

if (CONFIG_PATH) {
  const config = loadConfig(CONFIG_PATH);
  const configData = buildConfigData(config, DEVICE_ID, configVersion);
  configVersion = configData.configVersion;
  configHash = computeHash(configData);
}

if (!configVersion || Number.isNaN(configVersion)) {
  console.error('ERROR: configVersion requerido. Usa --version o --config.');
  process.exit(1);
}

const payload = {
  deviceId: DEVICE_ID,
  configVersion: configVersion,
  status,
  timestamp: new Date().toISOString(),
  ...(configHash ? { configHash } : {}),
  ...(REASON ? { reason: REASON } : {}),
  ...(REJECTED_FIELDS ? { rejectedFields: REJECTED_FIELDS.split(',') } : {}),
  ...(FIRMWARE ? { firmwareVersion: FIRMWARE } : {}),
};

const client = mqtt.connect(BROKER_URL, { clientId: `send-config-ack-${Date.now()}` });

client.on('connect', () => {
  const topic = `reactor/${DEVICE_ID}/config/ack`;
  client.publish(topic, JSON.stringify(payload), { qos: 1 }, () => {
    console.log(`\n✅ Config ACK publicado: ${topic}`);
    console.log(payload);
    client.end();
  });
});

client.on('error', (err) => {
  console.error('❌ MQTT:', err.message);
  process.exit(1);
});
