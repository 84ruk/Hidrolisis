import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { UserResponse } from '../../users/users.service';

/**
 * Valida que el usuario autenticado tenga un tenantId asignado.
 * SUPERADMIN está exento: puede operar sin tenant.
 *
 * Debe colocarse después de JwtAuthGuard (que popula request.user).
 *
 * Uso:
 *   @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
 */
@Injectable()
export class TenantGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { user } = context.switchToHttp().getRequest() as { user: UserResponse };

    if (!user) {
      throw new ForbiddenException('Unauthenticated');
    }

    // SUPERADMIN opera sin tenant
    if (user.role === Role.SUPERADMIN) {
      return true;
    }

    if (!user.tenantId) {
      throw new ForbiddenException('User is not assigned to any tenant');
    }

    return true;
  }
}
