import { Test } from '@nestjs/testing';
import { AuditService } from '../../src/audit/audit.service';
import { PrismaService } from '../../src/prisma/prisma.service';

const mockPrisma = {
  auditLog: {
    create: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
  },
};

describe('AuditService (019 F3)', () => {
  let service: AuditService;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module = await Test.createTestingModule({
      providers: [
        AuditService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get(AuditService);
  });

  describe('log', () => {
    it('persiste tenantId del actor cuando existe', async () => {
      mockPrisma.auditLog.create.mockResolvedValue({ id: 'log-1' });

      await service.log({
        actor: {
          id: 'u-1',
          email: 'admin@test.com',
          role: 'ADMIN',
          tenantId: 'tenant-a',
        },
        action: 'device.approve',
        entity: 'Device',
        entityId: 'dev-1',
      });

      expect(mockPrisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ tenantId: 'tenant-a' }),
      });
    });

    it('persiste tenantId null si no hay actor', async () => {
      mockPrisma.auditLog.create.mockResolvedValue({ id: 'log-2' });

      await service.log({
        action: 'device.config.ack',
        entity: 'Device',
        entityId: 'dev-1',
      });

      expect(mockPrisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ tenantId: null }),
      });
    });
  });

  describe('findAll', () => {
    it('aplica filtro tenant para ADMIN', async () => {
      mockPrisma.auditLog.findMany.mockResolvedValue([]);
      mockPrisma.auditLog.count.mockResolvedValue(0);

      await service.findAll({}, 'tenant-a');

      expect(mockPrisma.auditLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ tenantId: 'tenant-a' }),
        }),
      );
    });

    it('SUPERADMIN sin filtro tenant', async () => {
      mockPrisma.auditLog.findMany.mockResolvedValue([]);
      mockPrisma.auditLog.count.mockResolvedValue(0);

      await service.findAll({});

      expect(mockPrisma.auditLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.not.objectContaining({ tenantId: expect.anything() }),
        }),
      );
    });
  });
});
