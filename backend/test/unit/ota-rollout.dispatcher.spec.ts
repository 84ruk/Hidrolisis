/**
 * T052 — Dispatcher: flag off, sealed replay, atomic claim, expires, crash paths.
 */
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { OtaDispatchState, OtaRolloutStatus } from '@prisma/client';
import { OtaRolloutDispatcher } from '../../src/ota/ota-rollout.dispatcher';
import {
  ManifestExpiredError,
  OtaService,
} from '../../src/ota/ota.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { OtaRolloutStatusBridge } from '../../src/ota/ota-rollout-status.bridge';

describe('OtaRolloutDispatcher (T052 review)', () => {
  const prisma = {
    otaRolloutMembership: {
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
  };

  const ota = {
    claimNextMembershipAtomic: jest.fn(),
    publishDeployTrigger: jest.fn(),
  };

  const bridge = {
    recoverPending: jest.fn().mockResolvedValue(0),
    onDeploymentOutcome: jest.fn().mockResolvedValue(undefined),
  };

  let dispatcher: OtaRolloutDispatcher;

  async function build(enabled: boolean) {
    const module = await Test.createTestingModule({
      providers: [
        OtaRolloutDispatcher,
        { provide: PrismaService, useValue: prisma },
        { provide: OtaService, useValue: ota },
        { provide: OtaRolloutStatusBridge, useValue: bridge },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key === 'ota.rolloutDispatchEnabled' ? enabled : undefined,
          },
        },
      ],
    }).compile();
    return module.get(OtaRolloutDispatcher);
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    dispatcher = await build(false);
  });

  it('flag off → dispatch_disabled; 0 claim/publish/bridge recover', async () => {
    const r = await dispatcher.dispatchNext('roll-1');
    expect(r).toEqual({ outcome: 'dispatch_disabled' });
    expect(ota.claimNextMembershipAtomic).not.toHaveBeenCalled();
    expect(ota.publishDeployTrigger).not.toHaveBeenCalled();
    expect(bridge.recoverPending).not.toHaveBeenCalled();
  });

  describe('dispatchEnabled=true', () => {
    beforeEach(async () => {
      dispatcher = await build(true);
    });

    it('recupera bridge pendientes antes de claim', async () => {
      prisma.otaRolloutMembership.findFirst.mockResolvedValue(null);
      ota.claimNextMembershipAtomic.mockResolvedValue(null);
      await dispatcher.dispatchNext('roll-1');
      expect(bridge.recoverPending).toHaveBeenCalled();
    });

    it('crash post-publish (CLAIMED stuck) → replay mismo deployment; 0 create', async () => {
      prisma.otaRolloutMembership.findFirst.mockResolvedValue({
        id: 'm1',
        deviceId: 'd1',
        deploymentId: 'dep-1',
        claimId: 'c-old',
        deployment: { id: 'dep-1', updateId: 'upd-1' },
      });
      ota.publishDeployTrigger.mockResolvedValue({
        deviceId: 'd1',
        updateId: 'upd-1',
        topic: 'reactor/d1/ota/trigger',
      });
      prisma.otaRolloutMembership.updateMany.mockResolvedValue({ count: 1 });

      const r = await dispatcher.dispatchNext('roll-1');
      expect(r.outcome).toBe('published');
      if (r.outcome === 'published') {
        expect(r.replay).toBe(true);
        expect(r.deploymentId).toBe('dep-1');
      }
      expect(ota.claimNextMembershipAtomic).not.toHaveBeenCalled();
      expect(ota.publishDeployTrigger).toHaveBeenCalledWith('dep-1');
    });

    it('publish fallido → CLAIMED sin stamp PUBLISHED', async () => {
      prisma.otaRolloutMembership.findFirst.mockResolvedValue({
        id: 'm1',
        deviceId: 'd1',
        deploymentId: 'dep-1',
        claimId: 'c1',
        deployment: { id: 'dep-1', updateId: 'upd-1' },
      });
      ota.publishDeployTrigger.mockRejectedValue(new Error('broker_down'));
      const r = await dispatcher.dispatchNext('roll-1');
      expect(r.outcome).toBe('publish_failed');
      expect(prisma.otaRolloutMembership.updateMany).not.toHaveBeenCalled();
    });

    it('manifest expired en replay → no PUBLISHED; bridge FAILED', async () => {
      prisma.otaRolloutMembership.findFirst.mockResolvedValue({
        id: 'm1',
        deviceId: 'd1',
        deploymentId: 'dep-1',
        claimId: 'c1',
        deployment: { id: 'dep-1', updateId: 'upd-1' },
      });
      ota.publishDeployTrigger.mockRejectedValue(new ManifestExpiredError());
      const r = await dispatcher.dispatchNext('roll-1');
      expect(r.outcome).toBe('manifest_expired');
      expect(bridge.onDeploymentOutcome).toHaveBeenCalledWith({
        deploymentId: 'dep-1',
        updateId: 'upd-1',
        status: 'FAILED',
      });
    });

    it('claim atómico + publish OK', async () => {
      prisma.otaRolloutMembership.findFirst.mockResolvedValue(null);
      ota.claimNextMembershipAtomic.mockResolvedValue({
        kind: 'ready',
        membershipId: 'm1',
        deploymentId: 'dep-new',
        updateId: 'upd-new',
        deviceId: 'd1',
        claimId: 'claim-1',
      });
      ota.publishDeployTrigger.mockResolvedValue({
        deviceId: 'd1',
        updateId: 'upd-new',
        topic: 't',
      });
      prisma.otaRolloutMembership.updateMany.mockResolvedValue({ count: 1 });

      const r = await dispatcher.dispatchNext('roll-1');
      expect(r.outcome).toBe('published');
      expect(ota.claimNextMembershipAtomic).toHaveBeenCalledWith('roll-1');
      expect(prisma.otaRolloutMembership.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            dispatchState: OtaDispatchState.PUBLISHED,
          }),
        }),
      );
    });

    it('crash post-create simulado: claim reutiliza deployment (idempotente)', async () => {
      // Segunda invocación: claimNextMembershipAtomic devuelve mismo deploymentId
      prisma.otaRolloutMembership.findFirst.mockResolvedValue(null);
      ota.claimNextMembershipAtomic.mockResolvedValue({
        kind: 'ready',
        membershipId: 'm1',
        deploymentId: 'dep-same',
        updateId: 'upd-same',
        deviceId: 'd1',
        claimId: 'claim-2',
      });
      ota.publishDeployTrigger.mockResolvedValue({
        deviceId: 'd1',
        updateId: 'upd-same',
        topic: 't',
      });
      prisma.otaRolloutMembership.updateMany.mockResolvedValue({ count: 1 });

      const a = await dispatcher.dispatchNext('roll-1');
      const b = await dispatcher.dispatchNext('roll-1');
      expect(a.outcome).toBe('published');
      expect(b.outcome).toBe('published');
      if (a.outcome === 'published' && b.outcome === 'published') {
        expect(a.deploymentId).toBe(b.deploymentId);
      }
    });

    it('PAUSED / no work → noop', async () => {
      prisma.otaRolloutMembership.findFirst.mockResolvedValue(null);
      ota.claimNextMembershipAtomic.mockResolvedValue(null);
      const r = await dispatcher.dispatchNext('roll-1');
      expect(r).toEqual({ outcome: 'noop', reason: 'no_work' });
      expect(ota.publishDeployTrigger).not.toHaveBeenCalled();
    });

    it('GATE_SKIPPED desde claim atómico → 0 MQTT', async () => {
      prisma.otaRolloutMembership.findFirst.mockResolvedValue(null);
      ota.claimNextMembershipAtomic.mockResolvedValue({
        kind: 'gate_skipped',
        membershipId: 'm1',
        deploymentId: 'dep-gs',
        updateId: 'upd-gs',
        deviceId: 'd1',
        detail: 'edge_state_active',
      });
      const r = await dispatcher.dispatchNext('roll-1');
      expect(r.outcome).toBe('gate_skipped');
      expect(ota.publishDeployTrigger).not.toHaveBeenCalled();
    });
  });
});

describe('membershipOccupiesInFlightSlot contract', () => {
  // re-export sanity via policy import in companion file — see ota-rollout.policy.spec
  it('placeholder linkage', () => {
    expect(OtaRolloutStatus.RUNNING).toBeDefined();
  });
});
