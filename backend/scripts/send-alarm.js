#!/usr/bin/env node
/**
 * send-alarm.js — Envía una alarma MQTT bajo demanda.
 *
 * Uso:
 *   node scripts/send-alarm.js --message "Temperatura fuera de rango"
 *   node scripts/send-alarm.js --type TEMP_OVER_LIMIT --severity CRITICAL --message "Temp alta"
 *   node scripts/send-alarm.js --device reactor-002 --lotId clxxx...
 *
 * Opciones:
 *   --broker   URL del broker (default: mqtt://localhost:1883)
 *   --device   deviceId (default: reactor-001)
 *   --lotId    ID del lote (opcional)
 *   --type     AlarmType (default: GENERIC)
 *   --severity WARNING | CRITICAL (default: WARNING)
 *   --message  Texto del mensaje (requerido)
 */

const mqtt = require('mqtt');

const args = process.argv.slice(2);
const getArg = (flag, def) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : def;
};

const BROKER_URL = getArg('--broker', process.env.MQTT_BROKER_URL || 'mqtt://localhost:1883');
const DEVICE_ID = getArg('--device', 'reactor-001');
const LOT_ID = getArg('--lotId', null);
const TYPE = getArg('--type', 'GENERIC');
const SEVERITY = getArg('--severity', 'WARNING');
const MESSAGE = getArg('--message', 'Alarma de prueba desde script');

const VALID_TYPES = [
  'TEMP_SENSOR_FAIL', 'TEMP_OVER_LIMIT', 'PH_SENSOR_FAIL', 'PH_DOSE_LIMIT',
  'TANK_EMPTY', 'EMERGENCY_STOP', 'RESTART_DURING_PROCESS', 'GENERIC',
];
const VALID_SEVERITIES = ['WARNING', 'CRITICAL'];

const type = VALID_TYPES.includes(TYPE) ? TYPE : 'GENERIC';
const severity = VALID_SEVERITIES.includes(SEVERITY) ? SEVERITY : 'WARNING';

const client = mqtt.connect(BROKER_URL, { clientId: `send-alarm-${Date.now()}` });

client.on('connect', () => {
  const topic = `reactor/${DEVICE_ID}/alarm`;
  const payload = {
    timestamp: new Date().toISOString(),
    type,
    severity,
    message: MESSAGE,
  };
  if (LOT_ID) payload.lotId = LOT_ID;

  client.publish(topic, JSON.stringify(payload), { qos: 1 }, () => {
    console.log('\n⚠️  Alarma publicada:', topic);
    console.log('   type:', type, '| severity:', severity);
    console.log('   message:', MESSAGE);
    if (LOT_ID) console.log('   lotId:', LOT_ID);
    console.log('');
    client.end();
  });
});

client.on('error', (err) => {
  console.error('❌ MQTT:', err.message);
  process.exit(1);
});
