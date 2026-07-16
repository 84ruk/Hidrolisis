if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. Create backend/.env from .env.example.');
  process.exit(1);
}

import { PrismaClient, Role, UserStatus, LotStatus, ReactorState, DeviceStatus, OperationalAlertType, OperationalAlertSeverity, type Prisma } from '@prisma/client';
import * as argon2 from 'argon2';

const prisma = new PrismaClient();

const SUPERADMIN_EMAIL = 'superadmin@example.com';
const SUPERADMIN_PASSWORD = 'SuperAdmin123!';
const ADMIN_EMAIL = 'admin@example.com';
const ADMIN_PASSWORD = 'Admin123!';
const OPERATOR_EMAIL = 'operator@example.com';
const OPERATOR_PASSWORD = 'Operator123!';
const DEVICE_ID = 'reactor-001';
const DEVICE_MAC = 'F4:12:FA:4A:78:D8';

// ── Helpers ──────────────────────────────────────────────────────────────────

function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

function jitter(value: number, range: number): number {
  return parseFloat((value + (Math.random() - 0.5) * 2 * range).toFixed(2));
}

/** Simula la curva de temperatura según el estado del proceso */
function simulateTemp(state: ReactorState, elapsed: number, targetTemp: number, inactivationTemp: number): number {
  switch (state) {
    case 'PREHEAT':
      // Sube de 25°C al objetivo en ~30 min
      return jitter(Math.min(25 + (elapsed / 30) * (targetTemp - 25), targetTemp), 0.3);
    case 'STABILIZE':
    case 'REACTION':
      return jitter(targetTemp, 0.8);
    case 'INACTIVATION':
      // Sube del objetivo a la temp de inactivación en ~10 min
      return jitter(Math.min(targetTemp + (elapsed / 10) * (inactivationTemp - targetTemp), inactivationTemp), 0.4);
    case 'COMPLETE':
      return jitter(inactivationTemp, 0.2);
    default:
      return jitter(25, 0.5);
  }
}

/** Simula pH con oscilaciones y correcciones de bomba */
function simulatePH(state: ReactorState, minute: number, pHMin: number, pHMax: number): { pH: number; pumpActive: boolean } {
  if (state === 'PREHEAT' || state === 'INACTIVATION' || state === 'COMPLETE') {
    return { pH: jitter((pHMin + pHMax) / 2, 0.1), pumpActive: false };
  }
  // pH oscila y la bomba corrige cuando cae del mínimo
  const base = pHMin + (Math.sin(minute * 0.3) + 1) / 2 * (pHMax - pHMin);
  const pH = jitter(base, 0.15);
  return { pH: parseFloat(pH.toFixed(2)), pumpActive: pH < pHMin + 0.1 };
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const created: string[] = [];

  // 1. Usuarios
  for (const { email, password, role, firstName, lastName } of [
    { email: SUPERADMIN_EMAIL, password: SUPERADMIN_PASSWORD, role: Role.SUPERADMIN, firstName: 'Super', lastName: 'Admin' },
    { email: ADMIN_EMAIL,      password: ADMIN_PASSWORD,      role: Role.ADMIN,      firstName: 'Admin', lastName: 'System' },
    { email: OPERATOR_EMAIL,   password: OPERATOR_PASSWORD,   role: Role.OPERATOR,   firstName: 'Operador', lastName: 'Demo' },
  ]) {
    const exists = await prisma.user.findUnique({ where: { email } });
    if (!exists) {
      await prisma.user.create({
        data: { email, passwordHash: await argon2.hash(password), firstName, lastName, role, status: UserStatus.ACTIVE },
      });
      created.push(email);
    }
  }

  // 1.5 Dispositivo Principal
  let device = await prisma.device.findUnique({ where: { deviceId: DEVICE_ID } });
  if (!device) {
    device = await prisma.device.create({
      data: {
        deviceId: DEVICE_ID,
        label: 'Reactor Demo Principal',
        macAddress: DEVICE_MAC,
        chipId: 'ESP32-S3',
        status: DeviceStatus.ONLINE,
        isAllowed: true,
        ipAddress: '192.168.1.100',
        firmwareVersion: '1.2.0',
        freeHeapBytes: 154320,
        uptimeSeconds: 86450,
        lastSeenAt: new Date(),
        config: {
          create: {
            telemetryIntervalMs: 10000,
            safetyTempMaxC: 95.0,
            pumpMaxPulsesHour: 20,
          },
        },
      },
    });
    created.push(`dispositivo: ${device.deviceId}`);
  } else if (device.macAddress !== DEVICE_MAC) {
    device = await prisma.device.update({
      where: { deviceId: DEVICE_ID },
      data: { macAddress: DEVICE_MAC },
    });
    created.push(`dispositivo: ${device.deviceId} (MAC actualizada a ${DEVICE_MAC})`);
  }

  // 1.6 Alerta Operacional Demo
  const existingOpAlert = await prisma.operationalAlert.findFirst({
    where: { entityId: 'unauthorized-002' }
  });
  if (!existingOpAlert) {
    await prisma.operationalAlert.create({
      data: {
        type: OperationalAlertType.DEVICE_UNAUTHORIZED,
        severity: OperationalAlertSeverity.MEDIUM,
        message: 'Intento de conexión de dispositivo no autorizado',
        entity: 'Device',
        entityId: 'unauthorized-002',
        occurrences: 5,
      }
    });
    created.push('alerta operacional: unauthorized-002');
  }

  // 2. Recetas demo (idempotentes por nombre)
  const recipeDefinitions = [
    {
      name: 'Hidrólisis Estándar Demo',
      targetTempC: 55,
      pHMin: 4.5,
      pHMax: 5.5,
      reactionDurationMin: 120,
      inactivationTempC: 85,
      inactivationDurationMin: 15,
    },
    {
      name: 'Hidrólisis Suave',
      targetTempC: 45,
      pHMin: 5.8,
      pHMax: 6.5,
      reactionDurationMin: 90,
      inactivationTempC: 75,
      inactivationDurationMin: 10,
    },
    {
      name: 'Hidrólisis Intensiva',
      targetTempC: 60,
      pHMin: 4.0,
      pHMax: 4.8,
      reactionDurationMin: 150,
      inactivationTempC: 85,
      inactivationDurationMin: 20,
    },
  ] as const;

  const recipesByName: Record<string, Awaited<ReturnType<typeof prisma.reactorRecipe.create>>> = {};

  for (const def of recipeDefinitions) {
    let recipe = await prisma.reactorRecipe.findFirst({ where: { name: def.name, isLatest: true } });
    if (!recipe) {
      recipe = await prisma.reactorRecipe.create({
        data: {
          name: def.name,
          version: 1,
          isLatest: true,
          baseId: null,
          targetTempC: def.targetTempC,
          pHMin: def.pHMin,
          pHMax: def.pHMax,
          reactionDurationMin: def.reactionDurationMin,
          inactivationTempC: def.inactivationTempC,
          inactivationDurationMin: def.inactivationDurationMin,
        },
      });
      created.push(`receta: ${recipe.name}`);
    }
    recipesByName[def.name] = recipe;
  }

  const standardRecipe = recipesByName['Hidrólisis Estándar Demo'];

  // 3. Lote demo completado (solo si no existe para la receta estándar)
  const existingCompletedLot = await prisma.reactorLot.findFirst({
    where: { recipeId: standardRecipe.id, status: LotStatus.COMPLETED },
  });

  if (!existingCompletedLot) {
    // El proceso empezó hace 6 horas
    const processStart = addMinutes(new Date(), -360);

    const lot = await prisma.reactorLot.create({
      data: {
        recipeId: standardRecipe.id,
        status: LotStatus.COMPLETED,
        notes: 'Lote de demostración generado por seed',
        startedAt: processStart,
        completedAt: addMinutes(processStart, 185),
      },
    });

    // 4. Telemetría realista (una lectura cada 2 min → ~93 readings)
    const phases: Array<{ state: ReactorState; durationMin: number }> = [
      { state: 'PREHEAT',      durationMin: 30  },
      { state: 'STABILIZE',    durationMin: 10  },
      { state: 'REACTION',     durationMin: 120 },
      { state: 'INACTIVATION', durationMin: 20  },
      { state: 'COMPLETE',     durationMin: 5   },
    ];

    const readings: Prisma.TelemetryReadingCreateManyInput[] = [];
    let globalMinute = 0;

    for (const { state, durationMin } of phases) {
      for (let elapsed = 0; elapsed <= durationMin; elapsed += 2) {
        const timestamp = addMinutes(processStart, globalMinute + elapsed);
        const tempC = simulateTemp(state, elapsed, standardRecipe.targetTempC, standardRecipe.inactivationTempC);
        const { pH, pumpActive } = simulatePH(state, globalMinute + elapsed, standardRecipe.pHMin, standardRecipe.pHMax);
        const heaterOn = ['PREHEAT', 'STABILIZE', 'REACTION'].includes(state);

        readings.push({
          lotId: lot.id,
          deviceId: DEVICE_ID,
          timestamp,
          tempC,
          pH,
          heaterOn,
          pumpActive,
          reactorState: state,
        });
      }
      globalMinute += durationMin;
    }

    await prisma.telemetryReading.createMany({ data: readings });

    // 5. Alarmas de ejemplo (ya resueltas)
    await prisma.reactorAlarm.createMany({
      data: [
        {
          lotId: lot.id,
          deviceId: DEVICE_ID,
          type: 'PH_DOSE_LIMIT',
          severity: 'WARNING',
          message: 'Se superó el límite de pulsos de dosificación por hora',
          createdAt: addMinutes(processStart, 95),
          resolvedAt: addMinutes(processStart, 97),
        },
        {
          lotId: lot.id,
          deviceId: DEVICE_ID,
          type: 'TEMP_SENSOR_FAIL',
          severity: 'WARNING',
          message: 'Lectura de temperatura fuera de rango — recuperada automáticamente',
          createdAt: addMinutes(processStart, 42),
          resolvedAt: addMinutes(processStart, 43),
        },
      ],
    });

    created.push(`lote demo COMPLETED: ${lot.id} (${readings.length} lecturas)`);
  }

  // 6. Lote en ejecución reciente para telemetría "en vivo"
  const existingRunningLot = await prisma.reactorLot.findFirst({
    where: { status: LotStatus.RUNNING },
  });

  if (!existingRunningLot) {
    const runningRecipe = recipesByName['Hidrólisis Intensiva'] ?? standardRecipe;
    const processStart = addMinutes(new Date(), -60); // empezó hace 60 min

    const runningLot = await prisma.reactorLot.create({
      data: {
        recipeId: runningRecipe.id,
        status: LotStatus.RUNNING,
        notes: 'Lote en ejecución para demo en tiempo real',
        startedAt: processStart,
      },
    });

    const readings: Prisma.TelemetryReadingCreateManyInput[] = [];
    // Solo la fase de REACTION de la última hora
    for (let elapsed = 0; elapsed <= 60; elapsed += 2) {
      const timestamp = addMinutes(processStart, elapsed);
      const tempC = simulateTemp('REACTION', elapsed, runningRecipe.targetTempC, runningRecipe.inactivationTempC);
      const { pH, pumpActive } = simulatePH('REACTION', elapsed, runningRecipe.pHMin, runningRecipe.pHMax);
      const heaterOn = true;

      readings.push({
        lotId: runningLot.id,
        deviceId: DEVICE_ID,
        timestamp,
        tempC,
        pH,
        heaterOn,
        pumpActive,
        reactorState: 'REACTION',
      });
    }

    await prisma.telemetryReading.createMany({ data: readings });

    // Crear una alarma activa asociada a este lote
    await prisma.reactorAlarm.create({
      data: {
        lotId: runningLot.id,
        deviceId: DEVICE_ID,
        type: 'TEMP_OVER_LIMIT',
        severity: 'CRITICAL',
        message: 'Temperatura ligeramente por encima del setpoint durante más de 5 minutos',
        createdAt: addMinutes(processStart, 40),
        resolvedAt: null,
      },
    });

    created.push(`lote demo RUNNING: ${runningLot.id} (${readings.length} lecturas)`);
  }

  // 7. Lote abortado para probar flujos de error/histórico
  const existingAbortedLot = await prisma.reactorLot.findFirst({
    where: { status: LotStatus.ABORTED },
  });

  if (!existingAbortedLot) {
    const abortedRecipe = recipesByName['Hidrólisis Suave'] ?? standardRecipe;
    const processStart = addMinutes(new Date(), -180); // hace 3 horas

    const abortedLot = await prisma.reactorLot.create({
      data: {
        recipeId: abortedRecipe.id,
        status: LotStatus.ABORTED,
        notes: 'Lote abortado por alarma crítica',
        startedAt: processStart,
        completedAt: addMinutes(processStart, 45),
      },
    });

    const readings: Prisma.TelemetryReadingCreateManyInput[] = [];
    for (let elapsed = 0; elapsed <= 45; elapsed += 3) {
      const timestamp = addMinutes(processStart, elapsed);
      const tempC = simulateTemp('PREHEAT', elapsed, abortedRecipe.targetTempC, abortedRecipe.inactivationTempC);
      const { pH, pumpActive } = simulatePH('PREHEAT', elapsed, abortedRecipe.pHMin, abortedRecipe.pHMax);

      readings.push({
        lotId: abortedLot.id,
        deviceId: DEVICE_ID,
        timestamp,
        tempC,
        pH,
        heaterOn: true,
        pumpActive,
        reactorState: 'PREHEAT',
      });
    }

    await prisma.telemetryReading.createMany({ data: readings });

    await prisma.reactorAlarm.create({
      data: {
        lotId: abortedLot.id,
        deviceId: DEVICE_ID,
        type: 'EMERGENCY_STOP',
        severity: 'CRITICAL',
        message: 'Parada de emergencia activada durante el pre-calentamiento',
        createdAt: addMinutes(processStart, 40),
        resolvedAt: addMinutes(processStart, 50),
      },
    });

    created.push(`lote demo ABORTED: ${abortedLot.id} (${readings.length} lecturas)`);
  }

  if (created.length === 0) {
    console.log('Seed: todos los datos ya existen, sin cambios.');
    return;
  }

  console.log('Seed completado. Creado:');
  created.forEach((item) => console.log(' ', item));
  console.log('  Superadmin:', SUPERADMIN_EMAIL, '| Admin:', ADMIN_EMAIL);
}

main()
  .catch((e) => { console.error('Seed failed:', e); process.exit(1); })
  .finally(() => prisma.$disconnect());
