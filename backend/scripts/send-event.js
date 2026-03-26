#!/usr/bin/env node
/**
 * send-event.js — Envía un evento de cambio de estado MQTT.
 *
 * Uso:
 *   node scripts/send-event.js --state REACTION
 *   node scripts/send-event.js --device reactor-002 --state PREHEAT --message "Inicio precalentamiento"
 *
 * Opciones:
 *   --broker   URL del broker (default: mqtt://localhost:1883)
 *   --device   deviceId (default: reactor-001)
 *   --lotId    ID del lote (opcional)
 *   --state    ReactorState (requerido)
 *   --message  Mensaje opcional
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
const STATE = getArg('--state', 'IDLE');
const MESSAGE = getArg('--message', null);

const VALID_STATES = ['IDLE', 'PRECHECK', 'PREHEAT', 'STABILIZE', 'REACTION', 'INACTIVATION', 'COMPLETE', 'ALARM', 'MANUAL'];
const state = VALID_STATES.includes(STATE) ? STATE : 'IDLE';

const client = mqtt.connect(BROKER_URL, { clientId: `send-event-${Date.now()}` });

client.on('connect', () => {
  const topic = `reactor/${DEVICE_ID}/event`;
  const payload = {
    timestamp: new Date().toISOString(),
    state,
  };
  if (LOT_ID) payload.lotId = LOT_ID;
  if (MESSAGE) payload.message = MESSAGE;

  client.publish(topic, JSON.stringify(payload), { qos: 1 }, () => {
    console.log('\n▶  Evento publicado:', topic);
    console.log('   state:', state);
    if (LOT_ID) console.log('   lotId:', LOT_ID);
    if (MESSAGE) console.log('   message:', MESSAGE);
    console.log('');
    client.end();
  });
});

client.on('error', (err) => {
  console.error('❌ MQTT:', err.message);
  process.exit(1);
});
