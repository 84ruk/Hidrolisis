/**
 * T042 — ADMIN cross-tenant no llega a OtaService.deploy / MQTT.
 */
import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { OtaController } from '../../src/ota/ota.controller';
import { OtaService } from '../../src/ota/ota.service';
import { OtaRolloutService } from '../../src/ota/ota-rollout.service';
import { OtaRolloutDispatcher } from '../../src/ota/ota-rollout.dispatcher';
import { AuditService } from '../../src/audit/audit.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import type { UserResponse } from '../../src/users/users.service';

describe('OtaController.deploy tenant isolation (T042)', () => {
  let controller: OtaController;
  const mockOta = { deploy: jest.fn() };
  const mockRollouts = {};
  const mockAudit = { log: jest.fn() };
  const mockPrisma = {
    device: { findUnique: jest.fn() },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      controllers: [OtaController],
      providers: [
        { provide: OtaService, useValue: mockOta },
        { provide: OtaRolloutService, useValue: mockRollouts },
        {
          provide: OtaRolloutDispatcher,
          useValue: { dispatchNext: jest.fn() },
        },
        { provide: AuditService, useValue: mockAudit },
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();
    controller = module.get(OtaController);
  });

  it('ADMIN cross-tenant → NotFound; sin deploy ni audit', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({ tenantId: 'tenant-b' });
    const actor = {
      id: 'admin-a',
      email: 'a@test.com',
      role: Role.ADMIN,
      tenantId: 'tenant-a',
      firstName: null,
      lastName: null,
      status: 'ACTIVE',
      createdAt: new Date(),
      updatedAt: new Date(),
      lastLoginAt: null,
      emailVerifiedAt: null,
    } as UserResponse;

    await expect(
      controller.deploy('fw-1', 'reactor-x', actor, {
        headers: {},
        socket: { remoteAddress: '127.0.0.1' },
      } as never),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(mockOta.deploy).not.toHaveBeenCalled();
    expect(mockAudit.log).not.toHaveBeenCalled();
  });
});
