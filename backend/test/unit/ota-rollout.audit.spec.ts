/**
 * T051 — Auditoría durable de mutaciones del control plane (sin secretos).
 */
import { Test } from '@nestjs/testing';
import { Role } from '@prisma/client';
import { OtaController } from '../../src/ota/ota.controller';
import { OtaService } from '../../src/ota/ota.service';
import { OtaRolloutService } from '../../src/ota/ota-rollout.service';
import { OtaRolloutDispatcher } from '../../src/ota/ota-rollout.dispatcher';
import { AuditService } from '../../src/audit/audit.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MqttService } from '../../src/mqtt/mqtt.service';
import type { UserResponse } from '../../src/users/users.service';
import { rolloutMutationAuditMetadata } from '../../src/ota/ota-rollout-audit';

describe('ota-rollout audit metadata helper', () => {
  it('siempre incluye rolloutId + tenantId; unblock lleva reason', () => {
    const base = rolloutMutationAuditMetadata(
      { id: 'r1', tenantId: 't1', status: 'BLOCKED' },
      { reason: 'ticket-9', target: 'PAUSED' },
    );
    expect(base).toMatchObject({
      rolloutId: 'r1',
      tenantId: 't1',
      status: 'BLOCKED',
      reason: 'ticket-9',
      target: 'PAUSED',
    });
    expect(JSON.stringify(base)).not.toMatch(/token|password|secret/i);
  });
});

describe('OtaController rollout mutation audits (T051)', () => {
  let controller: OtaController;
  const mockAudit = { log: jest.fn() };
  const sample = {
    id: 'r1',
    tenantId: 'tenant-a',
    status: 'RUNNING',
    currentWave: 'W0',
    maxInFlight: 1,
    firmwareId: 'fw1',
    targetDeviceIds: ['d1'],
  };
  const mockRollouts = {
    create: jest.fn().mockResolvedValue(sample),
    start: jest.fn().mockResolvedValue(sample),
    pause: jest.fn().mockResolvedValue({ ...sample, status: 'PAUSED' }),
    resume: jest.fn().mockResolvedValue(sample),
    promote: jest.fn().mockResolvedValue({ ...sample, currentWave: 'W1' }),
    cancel: jest.fn().mockResolvedValue({ ...sample, status: 'CANCELLED' }),
    unblock: jest.fn().mockResolvedValue({ ...sample, status: 'PAUSED' }),
    get: jest.fn(),
  };

  const actor = {
    id: 'admin-a',
    email: 'a@t.com',
    role: Role.ADMIN,
    tenantId: 'tenant-a',
  } as UserResponse;

  const fakeReq = {
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
    get: () => undefined,
    ip: '127.0.0.1',
  } as never;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      controllers: [OtaController],
      providers: [
        { provide: OtaService, useValue: { deploy: jest.fn() } },
        { provide: OtaRolloutService, useValue: mockRollouts },
        {
          provide: OtaRolloutDispatcher,
          useValue: {
            dispatchNext: jest
              .fn()
              .mockResolvedValue({ outcome: 'dispatch_disabled' }),
          },
        },
        { provide: AuditService, useValue: mockAudit },
        { provide: PrismaService, useValue: {} },
        { provide: MqttService, useValue: { publish: jest.fn() } },
      ],
    }).compile();
    controller = module.get(OtaController);
  });

  function expectAudit(action: string, extra: Record<string, unknown> = {}) {
    expect(mockAudit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actor,
        action,
        entity: 'OtaRollout',
        entityId: 'r1',
        metadata: expect.objectContaining({
          rolloutId: 'r1',
          tenantId: 'tenant-a',
          ...extra,
        }),
      }),
    );
  }

  it('create audita actor + rolloutId + tenantId', async () => {
    await controller.createRollout(
      { tenantId: 'tenant-a', firmwareId: 'fw1', targetDeviceIds: ['d1'] },
      actor,
      fakeReq,
    );
    expectAudit('ota.rollout.create', { firmwareId: 'fw1' });
  });

  it.each([
    ['start', () => controller.startRollout('r1', actor, fakeReq), 'ota.rollout.start'],
    ['pause', () => controller.pauseRollout('r1', actor, fakeReq), 'ota.rollout.pause'],
    ['resume', () => controller.resumeRollout('r1', actor, fakeReq), 'ota.rollout.resume'],
    ['promote', () => controller.promoteRollout('r1', actor, fakeReq), 'ota.rollout.promote'],
    ['cancel', () => controller.cancelRollout('r1', actor, fakeReq), 'ota.rollout.cancel'],
  ] as const)('%s audita rolloutId+tenantId+actor', async (_n, call, action) => {
    await call();
    expectAudit(action);
  });

  it('unblock audita reason obligatorio', async () => {
    await controller.unblockRollout(
      'r1',
      { target: 'PAUSED', reason: 'evidence-42' },
      actor,
      fakeReq,
    );
    expectAudit('ota.rollout.unblock', {
      reason: 'evidence-42',
      target: 'PAUSED',
    });
  });

  it('GET no escribe audit mutante', async () => {
    mockRollouts.get.mockResolvedValue(sample);
    await controller.getRollout('r1');
    expect(mockAudit.log).not.toHaveBeenCalled();
  });
});
