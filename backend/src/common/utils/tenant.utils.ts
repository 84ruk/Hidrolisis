import { ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { UserResponse } from '../../users/users.service';

/**
 * Devuelve el tenantId a usar como filtro de consultas.
 * - SUPERADMIN: undefined (sin restricción — ve todo)
 * - Otros roles: tenantId del usuario (puede ser null si el usuario no tiene tenant asignado)
 */
export function resolveTenantFilter(user: UserResponse): string | undefined {
  if (user.role === Role.SUPERADMIN) return undefined;
  return user.tenantId ?? undefined;
}

/**
 * Valida que un recurso pertenezca al tenant requerido.
 * Si `requiredTenantId` es undefined (SUPERADMIN), el acceso siempre está permitido.
 * Lanza ForbiddenException si el recurso pertenece a otro tenant.
 */
export function assertTenantAccess(
  resourceTenantId: string | null,
  requiredTenantId: string | undefined,
): void {
  if (requiredTenantId === undefined) return;
  if (resourceTenantId !== requiredTenantId) {
    throw new ForbiddenException('Access denied: resource belongs to a different tenant');
  }
}
