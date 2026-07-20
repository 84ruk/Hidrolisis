import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OtaRolloutStatus,
  OtaRolloutWave,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertCanPromote,
  assertControlAllowsMutation,
  buildMembershipPlans,
  isBlockingDeployStatus,
  isWaveSuccessful,
  maxInFlightForWave,
  membershipOccupiesInFlightSlot,
  nextControlAfterCancel,
  nextControlAfterPause,
  nextControlAfterResume,
  nextControlAfterUnblock,
  requireNonEmptyTenantId,
  summarizeWaveCohortCounts,
  type OtaRolloutControlStatus,
} from './ota-rollout.policy';

export interface CreateOtaRolloutInput {
  /** Obligatorio — SUPERADMIN debe elegir tenant; nunca null/global. */
  tenantId: string;
  firmwareId: string;
  targetDeviceIds: string[];
  w0DeviceIds?: string[];
  channel?: string;
  createdBy?: string;
}

function mapUniqueRunningConflict(e: unknown): never | void {
  if (
    e instanceof Prisma.PrismaClientKnownRequestError &&
    e.code === 'P2002'
  ) {
    throw new ConflictException('tenant_already_has_running_rollout');
  }
  // Postgres unique_violation por si el driver no mapea el índice parcial.
  const msg = e instanceof Error ? e.message : String(e);
  if (/unique|ota_rollouts_one_running_per_tenant/i.test(msg)) {
    throw new ConflictException('tenant_already_has_running_rollout');
  }
}

/**
 * T051 — Control plane de rollout canary.
 * No inyecta MqttService: imposible publicar triggers desde este servicio.
 * Fan-out MQTT = T052.
 */
@Injectable()
export class OtaRolloutService {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: CreateOtaRolloutInput) {
    let tenantId: string;
    try {
      tenantId = requireNonEmptyTenantId(input.tenantId);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }

    const w0 = input.w0DeviceIds ?? [];
    let plans;
    try {
      plans = buildMembershipPlans(input.targetDeviceIds, w0);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }

    const maxInFlight = maxInFlightForWave('W0');

    // Una sola transacción: validar tenant/fw/devices + crear rollout+memberships.
    try {
      return await this.prisma.$transaction(async (tx) => {
        const tenant = await tx.tenant.findUnique({ where: { id: tenantId } });
        if (!tenant) {
          throw new NotFoundException('Tenant no encontrado');
        }

        const firmware = await tx.firmwareRelease.findUnique({
          where: { id: input.firmwareId },
        });
        if (!firmware) {
          throw new NotFoundException('Firmware no encontrado');
        }

        const devices = await tx.device.findMany({
          where: {
            deviceId: { in: input.targetDeviceIds },
            tenantId,
            isAllowed: true,
          },
          select: { deviceId: true },
        });
        if (devices.length !== input.targetDeviceIds.length) {
          throw new BadRequestException(
            'device_not_found_or_not_allowed_for_tenant',
          );
        }

        return tx.otaRollout.create({
          data: {
            tenantId,
            firmwareId: input.firmwareId,
            channel: input.channel ?? 'canary',
            status: OtaRolloutStatus.DRAFT,
            currentWave: OtaRolloutWave.W0,
            maxInFlight,
            targetDeviceIds: input.targetDeviceIds,
            w0DeviceIds: w0,
            createdBy: input.createdBy ?? null,
            memberships: {
              create: plans.map((p) => ({
                deviceId: p.deviceId,
                wave: p.wave as OtaRolloutWave,
                ordinal: p.ordinal,
              })),
            },
          },
          include: { memberships: { orderBy: { ordinal: 'asc' } } },
        });
      });
    } catch (e) {
      if (
        e instanceof BadRequestException ||
        e instanceof NotFoundException ||
        e instanceof ConflictException
      ) {
        throw e;
      }
      throw e;
    }
  }

  async get(id: string) {
    const rollout = await this.prisma.otaRollout.findUnique({
      where: { id },
      include: {
        memberships: {
          orderBy: { ordinal: 'asc' },
          include: {
            deployment: { select: { id: true, status: true, updateId: true } },
          },
        },
      },
    });
    if (!rollout) {
      throw new NotFoundException('Rollout no encontrado');
    }
    const currentWaveMembers = rollout.memberships.filter(
      (m) => m.wave === rollout.currentWave,
    );
    const memberRows = currentWaveMembers.map((m) => ({
      excluded: m.excluded,
      dispatchState: m.dispatchState,
      deployStatus: m.deployment?.status ?? null,
    }));
    const waveCohortCounts = summarizeWaveCohortCounts(memberRows);
    const inFlightCount = memberRows.filter((m) =>
      membershipOccupiesInFlightSlot({
        dispatchState: m.dispatchState,
        deployStatus: m.deployStatus,
      }),
    ).length;
    return { ...rollout, waveCohortCounts, inFlightCount };
  }

  /**
   * DRAFT → RUNNING (idempotente si ya RUNNING).
   * Tx + FOR UPDATE + unique parcial → ConflictException si otro RUNNING del tenant.
   */
  async start(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const rollout = await this.lockRollout(tx, id);
      if (rollout.status === OtaRolloutStatus.RUNNING) {
        return tx.otaRollout.findUniqueOrThrow({ where: { id } });
      }
      try {
        assertControlAllowsMutation(
          rollout.status as OtaRolloutControlStatus,
          'start',
        );
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
      if (rollout.status !== OtaRolloutStatus.DRAFT) {
        throw new BadRequestException(`start_invalid_from_${rollout.status}`);
      }

      try {
        return await tx.otaRollout.update({
          where: { id },
          data: { status: OtaRolloutStatus.RUNNING },
        });
      } catch (e) {
        mapUniqueRunningConflict(e);
        throw e;
      }
    });
  }

  async pause(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const rollout = await this.lockRollout(tx, id);
      try {
        const next = nextControlAfterPause(
          rollout.status as OtaRolloutControlStatus,
        );
        if (next === rollout.status) {
          return tx.otaRollout.findUniqueOrThrow({ where: { id } });
        }
        return tx.otaRollout.update({
          where: { id },
          data: { status: next as OtaRolloutStatus },
        });
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
    });
  }

  async resume(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const rollout = await this.lockRollout(tx, id);
      let next: OtaRolloutControlStatus;
      try {
        next = nextControlAfterResume(
          rollout.status as OtaRolloutControlStatus,
        );
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
      if (next === rollout.status) {
        return tx.otaRollout.findUniqueOrThrow({ where: { id } });
      }
      try {
        return await tx.otaRollout.update({
          where: { id },
          data: { status: next as OtaRolloutStatus },
        });
      } catch (e) {
        mapUniqueRunningConflict(e);
        throw e;
      }
    });
  }

  async cancel(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const rollout = await this.lockRollout(tx, id);
      try {
        const next = nextControlAfterCancel(
          rollout.status as OtaRolloutControlStatus,
        );
        if (next === rollout.status) {
          return tx.otaRollout.findUniqueOrThrow({ where: { id } });
        }
        return tx.otaRollout.update({
          where: { id },
          data: { status: next as OtaRolloutStatus },
        });
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
    });
  }

  /**
   * Desbloqueo explícito T050: solo desde BLOCKED, con reason obligatorio.
   */
  async unblock(
    id: string,
    opts: { target: 'PAUSED' | 'RUNNING'; reason: string },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const rollout = await this.lockRollout(tx, id);
      let next: OtaRolloutControlStatus;
      try {
        next = nextControlAfterUnblock(
          rollout.status as OtaRolloutControlStatus,
          opts.target,
          opts.reason,
        );
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
      try {
        return await tx.otaRollout.update({
          where: { id },
          data: {
            status: next as OtaRolloutStatus,
            blockedReason: null,
          },
        });
      } catch (e) {
        mapUniqueRunningConflict(e);
        throw e;
      }
    });
  }

  /**
   * Promote manual de wave. No publica MQTT. No auto-promote.
   * Cohorte inmutable: no hay API de mutación de target/memberships.
   */
  async promote(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const rollout = await this.lockRollout(tx, id);
      try {
        assertControlAllowsMutation(
          rollout.status as OtaRolloutControlStatus,
          'promote',
        );
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }

      const members = await tx.otaRolloutMembership.findMany({
        where: { rolloutId: id, wave: rollout.currentWave },
        include: { deployment: { select: { status: true } } },
      });

      for (const m of members) {
        const st = m.deployment?.status ?? null;
        if (!m.excluded && isBlockingDeployStatus(st)) {
          await tx.otaRollout.update({
            where: { id },
            data: {
              status: OtaRolloutStatus.BLOCKED,
              blockedReason: `blocking_status_${st}`,
            },
          });
          throw new BadRequestException('rollout_blocked_by_member_status');
        }
      }

      const waveOk = isWaveSuccessful(
        members.map((m) => ({
          excluded: m.excluded,
          deployStatus: m.deployment?.status ?? null,
        })),
      );

      const decision = assertCanPromote({
        controlStatus: rollout.status as OtaRolloutControlStatus,
        currentWaveSuccessful: waveOk,
        currentWave: rollout.currentWave as 'W0' | 'W1' | 'W2',
      });
      if (!decision.ok) {
        throw new BadRequestException(decision.reason);
      }

      return tx.otaRollout.update({
        where: { id },
        data: {
          currentWave: decision.nextWave as OtaRolloutWave,
          maxInFlight: maxInFlightForWave(decision.nextWave),
        },
      });
    });
  }

  private async lockRollout(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<{
    id: string;
    status: OtaRolloutStatus;
    currentWave: OtaRolloutWave;
    tenantId: string;
  }> {
    const rows = await tx.$queryRaw<
      Array<{
        id: string;
        status: OtaRolloutStatus;
        current_wave: OtaRolloutWave;
        tenant_id: string;
      }>
    >`SELECT id, status, current_wave, tenant_id FROM ota_rollouts WHERE id = ${id} FOR UPDATE`;
    if (!rows.length) {
      throw new NotFoundException('Rollout no encontrado');
    }
    const r = rows[0];
    return {
      id: r.id,
      status: r.status,
      currentWave: r.current_wave,
      tenantId: r.tenant_id,
    };
  }
}
