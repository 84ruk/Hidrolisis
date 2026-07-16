import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { AlertsService } from '../../src/alerts/alerts.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { OperationalAlertSeverity, OperationalAlertType, Role } from '@prisma/client';

// ── Mocks ───────────────────────────────────────────────────────────────────

const mockPrisma = {
  operationalAlert: {
    findFirst:   jest.fn(),
    findUnique:  jest.fn(),
    findMany:    jest.fn(),
    create:      jest.fn(),
    update:      jest.fn(),
    deleteMany:  jest.fn(),
    count:       jest.fn(),
  },
  device: {
    findUnique: jest.fn(),
    findMany:   jest.fn(),
  },
};

const mockConfig = { get: jest.fn() };

function makeAlert(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id:             'alert-1',
    type:           OperationalAlertType.CONFIG_RETRY_EXHAUSTED,
    severity:       OperationalAlertSeverity.HIGH,
    message:        'Retry exhausted for reactor-001',
    entity:         'Device',
    entityId:       'reactor-001',
    occurrences:    1,
    firstSeenAt:    new Date(),
    lastSeenAt:     new Date(),
    resolvedAt:     null,
    resolvedById:   null,
    resolvedByEmail: null,
    resolvedByRole: null,
    metadata:       null,
    ...overrides,
  };
}

// ── Suite ───────────────────────────────────────────────────────────────────

describe('AlertsService', () => {
  let service: AlertsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    // Timers reales — no interferir con los tests de throttle via Date.now()
    jest.useFakeTimers();

    const module = await Test.createTestingModule({
      providers: [
        AlertsService,
        { provide: PrismaService,   useValue: mockPrisma },
        { provide: ConfigService,   useValue: mockConfig },
      ],
    }).compile();

    service = module.get(AlertsService);
    mockPrisma.device.findUnique.mockResolvedValue({ tenantId: 'tenant-a' });
    mockPrisma.device.findMany.mockResolvedValue([]);
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
  });

  // ── raise: crea nueva alerta ───────────────────────────────────────────────

  describe('raise', () => {
    it('crea una nueva alerta si no existe ninguna activa del mismo tipo', async () => {
      const created = makeAlert();
      mockPrisma.operationalAlert.findFirst.mockResolvedValue(null);
      mockPrisma.operationalAlert.create.mockResolvedValue(created);

      const result = await service.raise({
        type:     OperationalAlertType.CONFIG_RETRY_EXHAUSTED,
        severity: OperationalAlertSeverity.HIGH,
        message:  'Retry exhausted',
        entityId: 'reactor-001',
        entity:   'Device',
      });

      expect(mockPrisma.operationalAlert.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ tenantId: 'tenant-a' }),
        }),
      );
      expect(result).toEqual(created);
    });

    it('incrementa occurrences y actualiza lastSeenAt si ya existe una alerta activa', async () => {
      const existing = makeAlert();
      const updated  = makeAlert({ occurrences: 2, lastSeenAt: new Date() });
      mockPrisma.operationalAlert.findFirst.mockResolvedValue(existing);
      mockPrisma.operationalAlert.update.mockResolvedValue(updated);

      const result = await service.raise({
        type:     OperationalAlertType.CONFIG_RETRY_EXHAUSTED,
        severity: OperationalAlertSeverity.HIGH,
        message:  'Retry exhausted again',
        entityId: 'reactor-001',
        entity:   'Device',
      });

      expect(mockPrisma.operationalAlert.create).not.toHaveBeenCalled();
      expect(mockPrisma.operationalAlert.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: existing.id },
          data: expect.objectContaining({ occurrences: { increment: 1 } }),
        }),
      );
      expect(result).toEqual(updated);
    });

    it('escala la severidad si la nueva es mayor que la existente', async () => {
      const existing = makeAlert({ severity: OperationalAlertSeverity.LOW });
      mockPrisma.operationalAlert.findFirst.mockResolvedValue(existing);
      mockPrisma.operationalAlert.update.mockResolvedValue(
        makeAlert({ severity: OperationalAlertSeverity.CRITICAL }),
      );

      await service.raise({
        type:     OperationalAlertType.CONFIG_RETRY_EXHAUSTED,
        severity: OperationalAlertSeverity.CRITICAL,
        message:  'Escalated',
        entityId: 'reactor-001',
        entity:   'Device',
      });

      expect(mockPrisma.operationalAlert.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ severity: OperationalAlertSeverity.CRITICAL }),
        }),
      );
    });

    it('no baja la severidad si la nueva es menor que la existente', async () => {
      const existing = makeAlert({ severity: OperationalAlertSeverity.CRITICAL });
      mockPrisma.operationalAlert.findFirst.mockResolvedValue(existing);
      mockPrisma.operationalAlert.update.mockResolvedValue(existing);

      await service.raise({
        type:     OperationalAlertType.CONFIG_RETRY_EXHAUSTED,
        severity: OperationalAlertSeverity.LOW,
        message:  'Lower severity',
        entityId: 'reactor-001',
        entity:   'Device',
      });

      expect(mockPrisma.operationalAlert.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ severity: OperationalAlertSeverity.CRITICAL }),
        }),
      );
    });

    it('retorna null si la misma clave se dispara dentro del período de throttle', async () => {
      mockPrisma.operationalAlert.findFirst.mockResolvedValue(null);
      mockPrisma.operationalAlert.create.mockResolvedValue(makeAlert());

      // Primera llamada — pasa el throttle
      await service.raise({
        type:     OperationalAlertType.CONFIG_RETRY_EXHAUSTED,
        severity: OperationalAlertSeverity.HIGH,
        message:  'First',
        entityId: 'reactor-001',
        entity:   'Device',
      });

      // Segunda llamada inmediata — debe ser bloqueada por el throttle
      const result = await service.raise({
        type:     OperationalAlertType.CONFIG_RETRY_EXHAUSTED,
        severity: OperationalAlertSeverity.HIGH,
        message:  'Second',
        entityId: 'reactor-001',
        entity:   'Device',
      });

      expect(result).toBeNull();
      // Solo 1 llamada a create/update (la primera)
      expect(mockPrisma.operationalAlert.create).toHaveBeenCalledTimes(1);
    });

    it('permite disparar después de que expira el throttle', async () => {
      mockPrisma.operationalAlert.findFirst.mockResolvedValue(null);
      mockPrisma.operationalAlert.create.mockResolvedValue(makeAlert());

      const input = {
        type:     OperationalAlertType.DEVICE_UNAUTHORIZED,
        severity: OperationalAlertSeverity.MEDIUM,
        message:  'Unauthorized',
        entityId: 'reactor-002',
        entity:   'Device',
      };

      await service.raise(input);
      // Avanzar 31 segundos — supera el throttle de 30s
      jest.advanceTimersByTime(31_000);
      await service.raise(input);

      expect(mockPrisma.operationalAlert.create).toHaveBeenCalledTimes(2);
    });

    it('diferentes entityIds tienen throttle independiente', async () => {
      mockPrisma.operationalAlert.findFirst.mockResolvedValue(null);
      mockPrisma.operationalAlert.create.mockResolvedValue(makeAlert());

      await service.raise({
        type:     OperationalAlertType.MAC_CONFLICT,
        severity: OperationalAlertSeverity.HIGH,
        message:  'MAC conflict A',
        entityId: 'reactor-001',
        entity:   'Device',
      });
      await service.raise({
        type:     OperationalAlertType.MAC_CONFLICT,
        severity: OperationalAlertSeverity.HIGH,
        message:  'MAC conflict B',
        entityId: 'reactor-002',
        entity:   'Device',
      });

      // Ambas deben haber pasado el throttle porque tienen entityId distinto
      expect(mockPrisma.operationalAlert.create).toHaveBeenCalledTimes(2);
    });
  });

  // ── resolve ────────────────────────────────────────────────────────────────

  describe('resolve', () => {
    const mockActor = { id: 'u-1', email: 'admin@test.com', role: Role.ADMIN, tenantId: 'tenant-a' } as never;

    it('marca resolvedAt y guarda el actor', async () => {
      const alert   = makeAlert({ tenantId: 'tenant-a' });
      const resolved = makeAlert({ resolvedAt: new Date(), resolvedByEmail: 'admin@test.com', tenantId: 'tenant-a' });
      mockPrisma.operationalAlert.findUnique.mockResolvedValue(alert);
      mockPrisma.operationalAlert.update.mockResolvedValue(resolved);

      const result = await service.resolve('alert-1', mockActor);

      expect(mockPrisma.operationalAlert.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            resolvedByEmail: 'admin@test.com',
            resolvedByRole:  Role.ADMIN,
          }),
        }),
      );
      expect(result.resolvedAt).toBeDefined();
    });

    it('retorna la alerta sin modificarla si ya está resuelta', async () => {
      const already = makeAlert({ resolvedAt: new Date(), tenantId: 'tenant-a' });
      mockPrisma.operationalAlert.findUnique.mockResolvedValue(already);

      const result = await service.resolve('alert-1', mockActor);

      expect(mockPrisma.operationalAlert.update).not.toHaveBeenCalled();
      expect(result).toEqual(already);
    });

    it('lanza NotFoundException si la alerta no existe', async () => {
      mockPrisma.operationalAlert.findUnique.mockResolvedValue(null);

      await expect(service.resolve('nonexistent', mockActor)).rejects.toThrow(NotFoundException);
    });

    it('lanza NotFoundException si la alerta es de otro tenant', async () => {
      mockPrisma.operationalAlert.findUnique.mockResolvedValue(
        makeAlert({ tenantId: 'tenant-b' }),
      );

      await expect(service.resolve('alert-1', mockActor)).rejects.toThrow(NotFoundException);
    });
  });

  // ── findAll ────────────────────────────────────────────────────────────────

  describe('findAll', () => {
    it('devuelve datos paginados y total', async () => {
      const alerts = [makeAlert(), makeAlert({ id: 'alert-2' })];
      mockPrisma.operationalAlert.findMany.mockResolvedValue(alerts);
      mockPrisma.operationalAlert.count.mockResolvedValue(2);

      const result = await service.findAll({ page: 1, limit: 10 });

      expect(result.data).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it('aplica filtro resolved=false correctamente', async () => {
      mockPrisma.operationalAlert.findMany.mockResolvedValue([]);
      mockPrisma.operationalAlert.count.mockResolvedValue(0);

      await service.findAll({ resolved: false });

      expect(mockPrisma.operationalAlert.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ resolvedAt: null }),
        }),
      );
    });

    it('aplica filtro resolved=true correctamente', async () => {
      mockPrisma.operationalAlert.findMany.mockResolvedValue([]);
      mockPrisma.operationalAlert.count.mockResolvedValue(0);

      await service.findAll({ resolved: true });

      expect(mockPrisma.operationalAlert.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ resolvedAt: { not: null } }),
        }),
      );
    });

    it('aplica filtro tenant cuando se provee tenantFilter', async () => {
      mockPrisma.device.findMany.mockResolvedValue([{ deviceId: 'reactor-001' }]);
      mockPrisma.operationalAlert.findMany.mockResolvedValue([]);
      mockPrisma.operationalAlert.count.mockResolvedValue(0);

      await service.findAll({}, 'tenant-a');

      expect(mockPrisma.operationalAlert.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: expect.arrayContaining([
              { tenantId: 'tenant-a' },
              expect.objectContaining({
                tenantId: null,
                entity: 'Device',
                entityId: { in: ['reactor-001'] },
              }),
            ]),
          }),
        }),
      );
    });

    it('usa valores por defecto page=1 limit=50 si no se especifican', async () => {
      mockPrisma.operationalAlert.findMany.mockResolvedValue([]);
      mockPrisma.operationalAlert.count.mockResolvedValue(0);

      await service.findAll({});

      expect(mockPrisma.operationalAlert.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0, take: 50 }),
      );
    });
  });
});
