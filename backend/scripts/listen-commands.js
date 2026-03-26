#!/usr/bin/env node
/**
 * listen-commands.js — Suscriptor a reactor/+/command para ver comandos que envía el backend.
 *
 * Uso:
 *   node scripts/listen-commands.js
 *   node scripts/listen-commands.js --broker mqtt://localhost:1883
 *
 * Útil para comprobar que POST /reactor/command publica correctamente en MQTT.
 */

const mqtt = require('mqtt');

const args = process.argv.slice(2);
const getArg = (flag, def) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : def;
};

const BROKER_URL = getArg('--broker', process.env.MQTT_BROKER_URL || 'mqtt://localhost:1883');

const client = mqtt.connect(BROKER_URL, { clientId: `listen-commands-${Date.now()}` });

client.on('connect', () => {
  client.subscribe('reactor/+/command', { qos: 1 }, (err) => {
    if (err) {
      console.error('❌ Error al suscribirse:', err.message);
      process.exit(1);
    }
    console.log('\n🎧 Escuchando comandos en reactor/+/command');
    console.log('   Broker:', BROKER_URL);
    console.log('   (Envía comandos desde POST /reactor/command o el frontend)\n');
  });
});

client.on('message', (topic, payload) => {
  let body;
  try {
    body = JSON.parse(payload.toString());
  } catch {
    body = payload.toString();
  }
  console.log('[', new Date().toISOString(), ']', topic);
  console.log('   ', typeof body === 'object' ? JSON.stringify(body, null, 2) : body);
  console.log('');
});

client.on('error', (err) => {
  console.error('❌ MQTT:', err.message);
  process.exit(1);
});
