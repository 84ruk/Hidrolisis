import { SkipThrottle } from '@nestjs/throttler';
import { Controller, Get, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { TenantGuard } from '../common/guards/tenant.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '@prisma/client';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { UserResponse } from '../users/users.service';
import { resolveReactorTenantFilter } from '../common/utils/reactor-tenant.utils';
import { AlertsService } from './alerts.service';
import { AlertQueryDto } from './dto/alert-query.dto';

@ApiTags('alerts')
@ApiBearerAuth()
@SkipThrottle({ auth: true })
@Controller('alerts')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles(Role.ADMIN, Role.SUPERADMIN)
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}

  @Get()
  @ApiOperation({ summary: 'Listar alertas operativas (admin)' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'type', required: false })
  @ApiQuery({ name: 'severity', required: false })
  @ApiQuery({ name: 'entity', required: false })
  @ApiQuery({ name: 'entityId', required: false })
  @ApiQuery({ name: 'resolved', required: false })
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  @ApiResponse({ status: 200, description: 'Lista paginada de alertas' })
  async findAll(@Query() query: AlertQueryDto, @CurrentUser() actor: UserResponse) {
    return this.alerts.findAll(query, resolveReactorTenantFilter(actor));
  }

  @Patch(':id/resolve')
  @ApiOperation({ summary: 'Resolver alerta operativa (admin)' })
  @ApiResponse({ status: 200, description: 'Alerta resuelta' })
  async resolve(@Param('id') id: string, @CurrentUser() actor: UserResponse) {
    return this.alerts.resolve(id, actor);
  }
}
