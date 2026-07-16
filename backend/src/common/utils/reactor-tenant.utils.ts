import { NotFoundException } from '@nestjs/common';
import { Role, type Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { UserResponse } from '../../users/users.service';
import { resolveTenantFilter } from './tenant.utils';

/**
 * Filtro tenant para endpoints REST de reactor (018).
 * SUPERADMIN → undefined (sin restricción); otros → tenantId del usuario.
 */
export function resolveReactorTenantFilter(user: UserResponse): string | undefined {
  return resolveTenantFilter(user);
}

/** Prisma where para `Device.tenantId` según scope del usuario. */
export function resolveDeviceTenantWhere(
  tenantFilter: string | undefined,
): { tenantId: string } | Record<string, never> {
  if (tenantFilter === undefined) {
    return {};
  }
  return { tenantId: tenantFilter };
}

/**
 * Restringe lecturas por `deviceId` cuando el dato no tiene `tenantId` propio.
 * SUPERADMIN → sin filtro adicional.
 */
export async function resolveDeviceIdsForTenantFilter(
  prisma: PrismaService,
  tenantFilter: string | undefined,
): Promise<string[] | undefined> {
  if (tenantFilter === undefined) {
    return undefined;
  }

  const devices = await prisma.device.findMany({
    where: { tenantId: tenantFilter },
    select: { deviceId: true },
  });
  return devices.map((d) => d.deviceId);
}

/** Filtro Prisma `{ deviceId: { in: [...] } }` para telemetry/alarm REST. */
export async function resolveDeviceIdInFilter(
  prisma: PrismaService,
  tenantFilter: string | undefined,
): Promise<{ deviceId: { in: string[] } } | Record<string, never>> {
  const ids = await resolveDeviceIdsForTenantFilter(prisma, tenantFilter);
  if (ids === undefined) {
    return {};
  }
  return { deviceId: { in: ids } };
}

/**
 * Valida acceso REST a un device por tenant.
 * Cross-tenant o device sin tenant (no SUPERADMIN) → NotFound (no revelar existencia).
 */
export async function assertTenantAccessToDevice(
  prisma: PrismaService,
  user: UserResponse,
  deviceId: string,
): Promise<void> {
  const device = await prisma.device.findUnique({
    where: { deviceId },
    select: { tenantId: true },
  });

  if (!device) {
    throw new NotFoundException(`Device ${deviceId} not found`);
  }

  if (user.role === Role.SUPERADMIN) {
    return;
  }

  if (!user.tenantId || device.tenantId !== user.tenantId) {
    throw new NotFoundException(`Device ${deviceId} not found`);
  }
}

/** Valida acceso REST a un lote por tenant (misma política que device). */
export async function assertTenantAccessToLot(
  prisma: PrismaService,
  user: UserResponse,
  lotId: string,
): Promise<void> {
  const lot = await prisma.reactorLot.findUnique({
    where: { id: lotId },
    select: { tenantId: true },
  });

  if (!lot) {
    throw new NotFoundException(`Lot ${lotId} not found`);
  }

  if (user.role === Role.SUPERADMIN) {
    return;
  }

  if (!user.tenantId || lot.tenantId !== user.tenantId) {
    throw new NotFoundException(`Lot ${lotId} not found`);
  }
}

type OperationalAlertTenantRef = {
  tenantId: string | null;
  entity: string | null;
  entityId: string | null;
};

/**
 * Filtro Prisma para operational alerts REST (019).
 * Incluye alertas con tenantId directo y legacy sin tenantId vía Device.entityId.
 */
export async function buildOperationalAlertTenantWhere(
  prisma: PrismaService,
  tenantFilter: string | undefined,
): Promise<Prisma.OperationalAlertWhereInput> {
  if (tenantFilter === undefined) {
    return {};
  }

  const deviceIds = await resolveDeviceIdsForTenantFilter(prisma, tenantFilter);

  return {
    OR: [
      { tenantId: tenantFilter },
      {
        tenantId: null,
        entity: 'Device',
        entityId: { in: deviceIds },
      },
    ],
  };
}

/** Valida acceso REST a operational alert. Cross-tenant → NotFound. */
export async function assertTenantAccessToOperationalAlert(
  prisma: PrismaService,
  user: UserResponse,
  alert: OperationalAlertTenantRef,
): Promise<void> {
  if (user.role === Role.SUPERADMIN) {
    return;
  }

  if (!user.tenantId) {
    throw new NotFoundException('Alert not found');
  }

  if (alert.tenantId === user.tenantId) {
    return;
  }

  if (alert.tenantId === null && alert.entity === 'Device' && alert.entityId) {
    await assertTenantAccessToDevice(prisma, user, alert.entityId);
    return;
  }

  throw new NotFoundException('Alert not found');
}
