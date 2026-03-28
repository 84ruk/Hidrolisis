#!/usr/bin/env node
/**
 * simulate.js — Simulador de proceso del reactor de hidrólisis enzimática
 *
 * Publica telemetría MQTT realista simulando el ciclo completo:
 *   IDLE → PRECHECK → PREHEAT → STABILIZE → REACTION → INACTIVATION → COMPLETE
 *
 * Uso:
 *   node scripts/simulate.js                   # tiempo real (1 lectura/10s)
 *   node scripts/simulate.js --fast            # acelerado (1 lectura/1s, proceso en ~3 min)
 *   node scripts/simulate.js --device reactor-002
 *   node scripts/simulate.js --broker mqtt://localhost:1883
 *   node scripts/simulate.js --lotId clxxx...   # asocia telemetría/alarmas/eventos a un lote
 *
 * Requiere: broker MQTT corriendo (docker compose up -d)
 */

const mqtt = require('mqtt');

// ── Config ──────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const getArg = (flag, def) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : def;
};
const hasFlag = (flag) => args.includes(flag);

const BROKER_URL  = getArg('--broker', process.env.MQTT_BROKER_URL || 'mqtt://localhost:1883');
const DEVICE_ID   = getArg('--device', 'reactor-001');
const LOT_ID      = getArg('--lotId', null);
const FAST        = hasFlag('--fast');
const INTERVAL_MS = FAST ? 1000 : 10_000;   // ms entre lecturas
const SPEED_LABEL = FAST ? '1 lectura/s (x10)' : '1 lectura/10s (tiempo real)';

// ── Proceso: fases con duración en número de lecturas ───────────────────────
// En modo normal: 1 lectura = 10s real → duración en lecturas = minutos × 6
// En modo fast:   1 lectura = 1s real  → duración en lecturas = minutos × 0.6 ≈ minutos ÷ 2 (redondeado)

const PHASES = [
  { state: 'IDLE',         readings: FAST ? 3  : 6,   label: 'Inactivo'      },
  { state: 'PRECHECK',     readings: FAST ? 3  : 12,  label: 'Verificación'  },
  { state: 'PREHEAT',      readings: FAST ? 18 : 180, label: 'Precalentando' },
  { state: 'STABILIZE',    readings: FAST ? 6  : 60,  label: 'Estabilizando' },
  { state: 'REACTION',     readings: FAST ? 30 : 720, label: 'Reacción'      },
  { state: 'INACTIVATION', readings: FAST ? 12 : 120, label: 'Inactivación'  },
  { state: 'COMPLETE',     readings: FAST ? 3  : 6,   label: 'Completado'    },
];

const TARGET_TEMP       = 55;
const INACTIVATION_TEMP = 85;
const PH_MIN            = 4.5;
const PH_MAX            = 5.5;

// ── Helpers ──────────────────────────────────────────────────────────────────

function jitter(v, range) {
  return parseFloat((v + (Math.random() - 0.5) * 2 * range).toFixed(2));
}

function simulateTemp(state, progress) {
  // progress: 0..1 dentro de la fase
  switch (state) {
    case 'IDLE':
    case 'PRECHECK':
      return jitter(25, 0.3);
    case 'PREHEAT':
      return jitter(25 + progress * (TARGET_TEMP - 25), 0.4);
    case 'STABILIZE':
    case 'REACTION':
      return jitter(TARGET_TEMP, 0.8);
    case 'INACTIVATION':
      return jitter(TARGET_TEMP + progress * (INACTIVATION_TEMP - TARGET_TEMP), 0.5);
    case 'COMPLETE':
      return jitter(INACTIVATION_TEMP, 0.2);
    default:
      return 25;
  }
}

function simulatePH(state, tick) {
  if (['IDLE', 'PRECHECK', 'INACTIVATION', 'COMPLETE'].includes(state)) {
    return { pH: jitter((PH_MIN + PH_MAX) / 2, 0.05), pumpActive: false };
  }
  const base = PH_MIN + ((Math.sin(tick * 0.25) + 1) / 2) * (PH_MAX - PH_MIN);
  const pH = jitter(base, 0.12);
  return { pH: parseFloat(pH.toFixed(2)), pumpActive: pH < PH_MIN + 0.15 };
}

function heaterOn(state) {
  return ['PREHEAT', 'STABILIZE', 'REACTION'].includes(state);
}

function formatDuration(totalReadings) {
  const totalSec = (totalReadings * INTERVAL_MS) / 1000;
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0 ? `${min}m ${sec}s` : `${min}m`;
}

// ── Main ─────────────────────────────────────────────────────────────────────

const client = mqtt.connect(BROKER_URL, { clientId: `reactor-sim-${Date.now()}` });

const totalReadings = PHASES.reduce((sum, p) => sum + p.readings, 0);

client.on('connect', () => {
  console.log(`\n🔬  Reactor Simulator`);
  console.log(`   Broker : ${BROKER_URL}`);
  console.log(`   Device : ${DEVICE_ID}`);
  console.log(`   Mode   : ${SPEED_LABEL}`);
  console.log(`   Tiempo : ~${formatDuration(totalReadings)} total\n`);

  let phaseIdx = 0;
  let readingInPhase = 0;
  let globalTick = 0;

  const interval = setInterval(() => {
    const phase = PHASES[phaseIdx];
    if (!phase) {
      clearInterval(interval);
      client.end();
      console.log('\n✅  Simulación completada.\n');
      return;
    }

    const progress = phase.readings > 1 ? readingInPhase / (phase.readings - 1) : 1;
    const tempC    = simulateTemp(phase.state, progress);
    const { pH, pumpActive } = simulatePH(phase.state, globalTick);

    const payload = {
      deviceId: DEVICE_ID,
      timestamp: new Date().toISOString(),
      tempC,
      pH,
      heaterOn: heaterOn(phase.state),
      pumpActive,
      state: phase.state,
    };
    if (LOT_ID) payload.lotId = LOT_ID;

    const topic = `reactor/${DEVICE_ID}/telemetry`;
    client.publish(topic, JSON.stringify(payload), { qos: 0 });

    // Log periódico (cada 5 lecturas en fast, cada 6 en normal)
    const logEvery = FAST ? 5 : 6;
    if (readingInPhase % logEvery === 0) {
      const bar = '█'.repeat(Math.round(progress * 10)) + '░'.repeat(10 - Math.round(progress * 10));
      process.stdout.write(
        `\r  [${phase.label.padEnd(14)}] ${bar} ${(progress * 100).toFixed(0).padStart(3)}%  T°: ${tempC.toFixed(1)} °C  pH: ${pH.toFixed(2)}  Bomba: ${pumpActive ? 'ON ' : 'OFF'}`,
      );
    }

    // Disparar alarma de prueba al iniciar REACTION
    if (phase.state === 'REACTION' && readingInPhase === 3) {
      const alarmPayload = {
        deviceId: DEVICE_ID,
        timestamp: new Date().toISOString(),
        type: 'PH_DOSE_LIMIT',
        severity: 'WARNING',
        message: 'Pulsos de dosificación por hora cerca del límite',
      };
      if (LOT_ID) alarmPayload.lotId = LOT_ID;
      client.publish(`reactor/${DEVICE_ID}/alarm`, JSON.stringify(alarmPayload), { qos: 1 });
      console.log('\n  ⚠️   Alarma publicada: PH_DOSE_LIMIT');
    }

    // Publicar evento de cambio de estado al inicio de cada fase
    if (readingInPhase === 0) {
      const eventPayload = {
        deviceId: DEVICE_ID,
        timestamp: new Date().toISOString(),
        state: phase.state,
      };
      if (LOT_ID) eventPayload.lotId = LOT_ID;
      client.publish(`reactor/${DEVICE_ID}/event`, JSON.stringify(eventPayload), { qos: 1 });
      if (phaseIdx > 0) console.log(`\n\n  ▶  Estado: ${phase.state}`);
    }

    readingInPhase++;
    globalTick++;

    if (readingInPhase >= phase.readings) {
      readingInPhase = 0;
      phaseIdx++;
    }
  }, INTERVAL_MS);
});

client.on('error', (err) => {
  console.error(`\n❌  Error MQTT: ${err.message}`);
  console.error('   ¿Está el broker corriendo? Ejecuta: docker compose up -d mqtt\n');
  process.exit(1);
});
