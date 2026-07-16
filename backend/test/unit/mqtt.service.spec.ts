import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MqttService } from '../../src/mqtt/mqtt.service';
import { MQTT_EVENTS } from '../../src/mqtt/mqtt.types';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AlertsService } from '../../src/alerts/alerts.service';

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Convierte un objeto a Buffer simulando el payload MQTT. */
function toBuffer(obj: Record<string, unknown>): Buffer {
  return Buffer.from(JSON.stringify(obj));
}

// ── Mocks ───────────────────────────────────────────────────────────────────

const mockConfigService = {
  get: jest.fn((key: string, fallback?: unknown) => {
    const map: Record<string, unknown> = {
      'mqtt.brokerUrl': 'mqtt://localhost:1883',
      'mqtt.clientId': 'test-client',
    };
    return map[key] ?? fallback;
  }),
};

const mockEmitter = {
  emit: jest.fn(),
};

const mockPrisma = {
  device: {
    findUnique: jest.fn(),
  },
};

const mockAlerts = {
  raise: jest.fn(),
};

/** Mock del cliente MQTT — evita la conexión real al broker. */
const mockMqttClient = {
  on: jest.fn(),
  subscribe: jest.fn(),
  publish: jest.fn(),
  end: jest.fn(),
};

// ── Suite ───────────────────────────────────────────────────────────────────

describe('MqttService — lógica de handleMessage', () => {
  let service: MqttService;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module = await Test.createTestingModule({
      providers: [
        MqttService,
        { provide: ConfigService, useValue: mockConfigService },
        { provide: EventEmitter2, useValue: mockEmitter },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AlertsService, useValue: mockAlerts },
      ],
    }).compile();

    service = module.get(MqttService);

    // Reemplazar el cliente MQTT interno con el mock sin iniciar conexión real
    (service as any).client = mockMqttClient;

    // Exponer el método privado para testing de caja blanca
    (service as any).handleMessage = (service as any).handleMessage.bind(service);
    (service as any).isRateLimited = (service as any).isRateLimited.bind(service);
    (service as any).extractDeviceId = (service as any).extractDeviceId.bind(service);
    // Limpiar rate limits entre tests
    (service as any).rateLimits = new Map<string, number>();
    (service as any).deviceAllowCache = new Map<string, { allowed: boolean; hasSecret: boolean; checkedAt: number }>();

    mockPrisma.device.findUnique.mockResolvedValue({ isAllowed: true, deviceSecret: 'hash' });
  });

  // ── extractDeviceId ────────────────────────────────────────────────────────

  describe('extractDeviceId', () => {
    it('extrae el deviceId correctamente del topic', () => {
      const id = (service as any).extractDeviceId('reactor/reactor-001/telemetry');
      expect(id).toBe('reactor-001');
    });

    it('retorna null para topic malformado', () => {
      const id = (service as any).extractDeviceId('invalido/sin/formato');
      expect(id).toBeNull();
    });
  });

  // ── handleMessage — routing ────────────────────────────────────────────────

  describe('handleMessage — routing de eventos', () => {
    it('emite TELEMETRY para topic reactor/*/telemetry', async () => {
      const payload = { deviceId: 'reactor-001', tempC: 55 };

      await (service as any).handleMessage('reactor/reactor-001/telemetry', toBuffer(payload));

      expect(mockEmitter.emit).toHaveBeenCalledWith(
        MQTT_EVENTS.TELEMETRY,
        expect.objectContaining({ deviceId: 'reactor-001', tempC: 55 }),
      );
    });

    it('emite ALARM para topic reactor/*/alarm', async () => {
      const payload = { deviceId: 'reactor-001', message: 'Error crítico' };

      await (service as any).handleMessage('reactor/reactor-001/alarm', toBuffer(payload));

      expect(mockEmitter.emit).toHaveBeenCalledWith(
        MQTT_EVENTS.ALARM,
        expect.objectContaining({ deviceId: 'reactor-001', message: 'Error crítico' }),
      );
    });

    it('emite EVENT para topic reactor/*/event', async () => {
      const payload = { deviceId: 'reactor-001', state: 'RUNNING' };

      await (service as any).handleMessage('reactor/reactor-001/event', toBuffer(payload));

      expect(mockEmitter.emit).toHaveBeenCalledWith(
        MQTT_EVENTS.EVENT,
        expect.objectContaining({ state: 'RUNNING' }),
      );
    });

    it('emite HEARTBEAT para topic reactor/*/heartbeat cuando el device está permitido', async () => {
      const payload = { deviceId: 'reactor-001', firmwareVersion: '1.2.0' };

      await (service as any).handleMessage('reactor/reactor-001/heartbeat', toBuffer(payload));

      expect(mockEmitter.emit).toHaveBeenCalledWith(
        MQTT_EVENTS.HEARTBEAT,
        expect.objectContaining({ firmwareVersion: '1.2.0' }),
      );
    });

    it('ignora heartbeat de device desconocido (no auto-registro)', async () => {
      mockPrisma.device.findUnique.mockResolvedValue(null);

      await (service as any).handleMessage(
        'reactor/intruso-001/heartbeat',
        toBuffer({ deviceId: 'intruso-001' }),
      );

      expect(mockEmitter.emit).not.toHaveBeenCalled();
      expect(mockAlerts.raise).not.toHaveBeenCalled();
    });

    it('ignora heartbeat de device no permitido sin alerta operativa', async () => {
      mockPrisma.device.findUnique.mockResolvedValue({ isAllowed: false, deviceSecret: 'hash' });

      await (service as any).handleMessage(
        'reactor/reactor-001/heartbeat',
        toBuffer({ deviceId: 'reactor-001' }),
      );

      expect(mockEmitter.emit).not.toHaveBeenCalled();
      expect(mockAlerts.raise).not.toHaveBeenCalled();
    });

    it('emite CONFIG_ACK para topic reactor/*/config/ack', async () => {
      const payload = { deviceId: 'reactor-001', status: 'applied', configVersion: 2 };

      await (service as any).handleMessage('reactor/reactor-001/config/ack', toBuffer(payload));

      expect(mockEmitter.emit).toHaveBeenCalledWith(
        MQTT_EVENTS.CONFIG_ACK,
        expect.objectContaining({ status: 'applied', configVersion: 2 }),
      );
    });

    it('ignora silenciosamente topics desconocidos', async () => {
      await (service as any).handleMessage('reactor/reactor-001/desconocido', toBuffer({ deviceId: 'reactor-001' }));

      expect(mockEmitter.emit).not.toHaveBeenCalled();
    });
  });

  // ── handleMessage — validación deviceId ────────────────────────────────────

  describe('handleMessage — validación de deviceId', () => {
    it('descarta el mensaje si el deviceId del payload no coincide con el del topic', async () => {
      const payload = { deviceId: 'intruso', tempC: 55 };

      await (service as any).handleMessage('reactor/reactor-001/telemetry', toBuffer(payload));

      expect(mockEmitter.emit).not.toHaveBeenCalled();
    });

    it('acepta el mensaje si el deviceId coincide con el del topic', async () => {
      const payload = { deviceId: 'reactor-001', tempC: 55 };

      await (service as any).handleMessage('reactor/reactor-001/telemetry', toBuffer(payload));

      expect(mockEmitter.emit).toHaveBeenCalledWith(MQTT_EVENTS.TELEMETRY, expect.anything());
    });

    it('acepta el mensaje si el payload no incluye deviceId (se toma del topic)', async () => {
      const payload = { tempC: 55 }; // sin deviceId en payload

      await (service as any).handleMessage('reactor/reactor-001/telemetry', toBuffer(payload as any));

      expect(mockEmitter.emit).toHaveBeenCalledWith(
        MQTT_EVENTS.TELEMETRY,
        expect.objectContaining({ deviceId: 'reactor-001' }),
      );
    });

    it('ignora topic malformado sin emitir nada', async () => {
      await (service as any).handleMessage('sin-formato', toBuffer({ deviceId: 'x' }));

      expect(mockEmitter.emit).not.toHaveBeenCalled();
    });
  });

  // ── handleMessage — JSON inválido ──────────────────────────────────────────

  describe('handleMessage — payload inválido', () => {
    it('ignora el mensaje si el JSON es inválido', async () => {
      await (service as any).handleMessage('reactor/reactor-001/telemetry', Buffer.from('{invalido'));

      expect(mockEmitter.emit).not.toHaveBeenCalled();
    });
  });

  // ── Rate limiting ──────────────────────────────────────────────────────────

  describe('rate limiting', () => {
    it('procesa el primer mensaje de telemetría siempre', async () => {
      await (service as any).handleMessage(
        'reactor/reactor-001/telemetry',
        toBuffer({ deviceId: 'reactor-001', tempC: 55 }),
      );

      expect(mockEmitter.emit).toHaveBeenCalledTimes(1);
    });

    it('descarta un segundo mensaje de telemetría del mismo device dentro de 2 s', async () => {
      const payload = toBuffer({ deviceId: 'reactor-001', tempC: 55 });

      await (service as any).handleMessage('reactor/reactor-001/telemetry', payload);
      await (service as any).handleMessage('reactor/reactor-001/telemetry', payload);

      // Solo el primero debe pasar
      expect(mockEmitter.emit).toHaveBeenCalledTimes(1);
    });

    it('no afecta a devices distintos entre sí (rate limit por deviceId)', async () => {
      const payload1 = toBuffer({ deviceId: 'reactor-001', tempC: 55 });
      const payload2 = toBuffer({ deviceId: 'reactor-002', tempC: 60 });

      await (service as any).handleMessage('reactor/reactor-001/telemetry', payload1);
      await (service as any).handleMessage('reactor/reactor-002/telemetry', payload2);

      expect(mockEmitter.emit).toHaveBeenCalledTimes(2);
    });

    it('descarta segundo heartbeat del mismo device dentro de 5 s', async () => {
      const payload = toBuffer({ deviceId: 'reactor-001' });

      await (service as any).handleMessage('reactor/reactor-001/heartbeat', payload);
      await (service as any).handleMessage('reactor/reactor-001/heartbeat', payload);

      expect(mockEmitter.emit).toHaveBeenCalledTimes(1);
    });

    it('las alarmas no tienen rate limiting — todas pasan', async () => {
      const payload = toBuffer({ deviceId: 'reactor-001', message: 'Error' });

      await (service as any).handleMessage('reactor/reactor-001/alarm', payload);
      await (service as any).handleMessage('reactor/reactor-001/alarm', payload);
      await (service as any).handleMessage('reactor/reactor-001/alarm', payload);

      expect(mockEmitter.emit).toHaveBeenCalledTimes(3);
    });
  });

  // ── publish ────────────────────────────────────────────────────────────────

  describe('publish', () => {
    it('publica en el cliente MQTT con las opciones correctas', () => {
      service.publish('reactor/reactor-001/command', '{"command":"start"}', { retain: true, qos: 1 });

      expect(mockMqttClient.publish).toHaveBeenCalledWith(
        'reactor/reactor-001/command',
        '{"command":"start"}',
        { retain: true, qos: 1 },
      );
    });

    it('usa retain=false y qos=0 por defecto', () => {
      service.publish('any/topic', 'payload');

      expect(mockMqttClient.publish).toHaveBeenCalledWith(
        'any/topic',
        'payload',
        { retain: false, qos: 0 },
      );
    });
  });
});
