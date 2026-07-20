/**
 * T051 — Cada endpoint de rollout: mqtt.publish = 0 y OtaService.deploy = 0.
 */
import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { OtaController } from '../../src/ota/ota.controller';
import { OtaService } from '../../src/ota/ota.service';
import { OtaRolloutService } from '../../src/ota/ota-rollout.service';
import { OtaRolloutDispatcher } from '../../src/ota/ota-rollout.dispatcher';
import { AuditService } from '../../src/audit/audit.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';
import type { UserResponse } from '../../src/users/users.service';

describe('OtaController rollouts — cero fan-out MQTT (T051)', () => {
  let controller: OtaController;
  const mockOta = { deploy: jest.fn() };
  const mockMqtt = { publish: jest.fn() };
  const mockDispatcher = {
    dispatchNext: jest.fn().mockResolvedValue({ outcome: 'dispatch_disabled' }),
    isDispatchEnabled: jest.fn().mockReturnValue(false),
  };
  const mockRollouts = {
    create: jest.fn(),
    get: jest.fn(),
    start: jest.fn(),
    pause: jest.fn(),
    resume: jest.fn(),
    promote: jest.fn(),
    cancel: jest.fn(),
    unblock: jest.fn(),
  };
  const mockAudit = { log: jest.fn() };
  const mockPrisma = { device: { findUnique: jest.fn() } };

  const adminA = {
    id: 'admin-a',
    role: Role.ADMIN,
    tenantId: 'tenant-a',
    email: 'a@t.com',
  } as UserResponse;

  const fakeReq = {
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
    get: () => undefined,
    ip: '127.0.0.1',
  } as never;

  const sample = {
    id: 'r1',
    status: 'RUNNING',
    tenantId: 'tenant-a',
    currentWave: 'W0',
    maxInFlight: 1,
    targetDeviceIds: ['d1'],
    firmwareId: 'fw1',
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    Object.values(mockRollouts).forEach((fn) =>
      (fn as jest.Mock).mockResolvedValue(sample),
    );
    const module = await Test.createTestingModule({
      controllers: [OtaController],
      providers: [
        { provide: OtaService, useValue: mockOta },
        { provide: OtaRolloutService, useValue: mockRollouts },
        { provide: OtaRolloutDispatcher, useValue: mockDispatcher },
        { provide: AuditService, useValue: mockAudit },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: MqttService, useValue: mockMqtt },
      ],
    }).compile();
    controller = module.get(OtaController);
  });

  function assertNoFanOut() {
    expect(mockMqtt.publish).not.toHaveBeenCalled();
    expect(mockOta.deploy).not.toHaveBeenCalled();
  }

  it('dispatch-next con flag off no publica MQTT', async () => {
    const r = await controller.dispatchNext('r1', adminA, fakeReq);
    expect(r).toEqual({ outcome: 'dispatch_disabled' });
    assertNoFanOut();
    expect(mockDispatcher.dispatchNext).toHaveBeenCalledWith('r1');
  });

  it('create cross-tenant ADMIN rechazado sin MQTT', async () => {
    await expect(
      controller.createRollout(
        { tenantId: 'tenant-b', firmwareId: 'fw', targetDeviceIds: ['d1'] },
        adminA,
        fakeReq,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    assertNoFanOut();
  });

  it.each([
    ['start', () => controller.startRollout('r1', adminA, fakeReq)],
    ['pause', () => controller.pauseRollout('r1', adminA, fakeReq)],
    ['resume', () => controller.resumeRollout('r1', adminA, fakeReq)],
    ['promote', () => controller.promoteRollout('r1', adminA, fakeReq)],
    ['cancel', () => controller.cancelRollout('r1', adminA, fakeReq)],
    [
      'unblock',
      () =>
        controller.unblockRollout(
          'r1',
          { target: 'PAUSED', reason: 'ticket' },
          adminA,
          fakeReq,
        ),
    ],
    ['get', () => controller.getRollout('r1')],
  ] as const)('%s → mqtt.publish 0 + deploy 0', async (_name, call) => {
    await call();
    assertNoFanOut();
  });

  it('create OK → mqtt.publish 0', async () => {
    await controller.createRollout(
      { tenantId: 'tenant-a', firmwareId: 'fw', targetDeviceIds: ['d1'] },
      adminA,
      fakeReq,
    );
    assertNoFanOut();
  });
});
