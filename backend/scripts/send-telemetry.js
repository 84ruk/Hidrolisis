#!/usr/bin/env node
/**
 * send-telemetry.js — Envía mensajes de telemetría MQTT bajo demanda.
 *
 * Uso:
 *   node scripts/send-telemetry.js
 *   node scripts/send-telemetry.js --count 10 --interval 2000 --state REACTION
 *   node scripts/send-telemetry.js --device reactor-002 --lotId clxxx...
 *   node scripts/send-telemetry.js --temp 52 --ph 5.0
 *
 * Opciones:
 *   --broker   URL del broker (default: mqtt://localhost:1883)
 *   --device   deviceId (default: reactor-001)
 *   --lotId    ID del lote (opcional)
 *   --state    Estado del reactor (default: IDLE)
 *   --temp     Temperatura °C (default: según estado)
 *   --ph       pH (default: según estado)
 *   --count    Número de lecturas (default: 1)
 *   --interval ms entre lecturas (default: 1000)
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
const TEMP_ARG = getArg('--temp', null);
const PH_ARG = getArg('--ph', null);
const COUNT = Math.max(1, parseInt(getArg('--count', '1'), 10));
const INTERVAL_MS = Math.max(100, parseInt(getArg('--interval', '1000'), 10));

const VALID_STATES = ['IDLE', 'PRECHECK', 'PREHEAT', 'STABILIZE', 'REACTION', 'INACTIVATION', 'COMPLETE', 'ALARM', 'MANUAL'];
const state = VALID_STATES.includes(STATE) ? STATE : 'IDLE';

function defaultTemp(s) {
  if (TEMP_ARG != null) return parseFloat(TEMP_ARG);
  switch (s) {
    case 'PREHEAT':
    case 'STABILIZE':
    case 'REACTION':
      return 55;
    case 'INACTIVATION':
    case 'COMPLETE':
      return 80;
    default:
      return 25;
  }
}

function defaultPH(s) {
  if (PH_ARG != null) return parseFloat(PH_ARG);
  return 5.0;
}

function heaterOn(s) {
  return ['PREHEAT', 'STABILIZE', 'REACTION'].includes(s);
}

const client = mqtt.connect(BROKER_URL, { clientId: `send-telemetry-${Date.now()}` });

client.on('connect', () => {
  const topic = `reactor/${DEVICE_ID}/telemetry`;
  let sent = 0;

  const sendOne = () => {
    const tempC = defaultTemp(state);
    const pH = defaultPH(state);
    const payload = {
      timestamp: new Date().toISOString(),
      tempC,
      pH,
      heaterOn: heaterOn(state),
      pumpActive: false,
      state,
    };
    if (LOT_ID) payload.lotId = LOT_ID;

    client.publish(topic, JSON.stringify(payload), { qos: 0 });
    sent++;
    console.log(`  [${sent}/${COUNT}] ${topic}  state=${state} tempC=${tempC} pH=${pH}`);

    if (sent < COUNT) {
      setTimeout(sendOne, INTERVAL_MS);
    } else {
      client.end();
      console.log('\n✅ Enviadas', COUNT, 'lecturas.\n');
    }
  };

  console.log(`\n📤 Telemetría → ${topic} (${COUNT} lecturas, cada ${INTERVAL_MS} ms)\n`);
  sendOne();
});

client.on('error', (err) => {
  console.error('❌ MQTT:', err.message);
  process.exit(1);
});
