import { SkipThrottle } from '@nestjs/throttler';
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuditService } from '../audit/audit.service';
import { getRequestMetadata } from '../audit/audit.utils';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateUserStatusDto } from './dto/update-user-status.dto';
import { UserQueryDto } from './dto/user-query.dto';
import { UserResponseDto } from './dto/user-response.dto';
import { UserResponse, UsersService } from './users.service';

/**
 * Gestión de usuarios: ADMIN y SUPERADMIN.
 * POST /users = creación administrativa. AuthService.register() reutiliza UsersService.create().
 */
@ApiTags('users')
@ApiBearerAuth()
@SkipThrottle({ auth: true })
@Controller('users')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.SUPERADMIN)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Crear usuario (admin)' })
  @ApiBody({ type: CreateUserDto })
  @ApiResponse({ status: 201, description: 'Usuario creado', type: UserResponseDto })
  @ApiResponse({ status: 403, description: 'Solo ADMIN o SUPERADMIN' })
  @ApiResponse({ status: 409, description: 'Email ya existe' })
  async create(
    @Body() dto: CreateUserDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ): Promise<UserResponse> {
    if (dto.role === Role.SUPERADMIN && actor.role !== Role.SUPERADMIN) {
      throw new ForbiddenException('Only SUPERADMIN can create SUPERADMIN users');
    }
    const user = await this.usersService.create(dto);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'user.create',
      entity: 'User',
      entityId: user.id,
      metadata: { email: user.email, role: user.role },
      ipAddress,
      userAgent,
    });
    return user;
  }

  @Get()
  @ApiOperation({ summary: 'Listar usuarios (admin)' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'status', required: false, enum: ['ACTIVE', 'INACTIVE', 'SUSPENDED'] })
  @ApiResponse({
    status: 200,
    description: 'Lista paginada',
    schema: { properties: { data: { type: 'array', items: { $ref: '#/components/schemas/UserResponseDto' } }, total: { type: 'number' } } },
  })
  @ApiResponse({ status: 403, description: 'Solo ADMIN o SUPERADMIN' })
  async findAll(@Query() query: UserQueryDto): Promise<{ data: UserResponse[]; total: number }> {
    return this.usersService.findAll(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Obtener usuario por ID (admin)' })
  @ApiParam({ name: 'id' })
  @ApiResponse({ status: 200, description: 'Usuario', type: UserResponseDto })
  @ApiResponse({ status: 403, description: 'Solo ADMIN o SUPERADMIN' })
  @ApiResponse({ status: 404, description: 'Usuario no encontrado' })
  async findOne(@Param('id') id: string): Promise<UserResponse> {
    return this.usersService.findOne(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Actualizar usuario (admin)' })
  @ApiParam({ name: 'id' })
  @ApiBody({ type: UpdateUserDto })
  @ApiResponse({ status: 200, description: 'Usuario actualizado', type: UserResponseDto })
  @ApiResponse({ status: 403, description: 'Solo ADMIN o SUPERADMIN' })
  @ApiResponse({ status: 404, description: 'Usuario no encontrado' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateUserDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ): Promise<UserResponse> {
    const user = await this.usersService.update(id, dto, actor);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'user.update',
      entity: 'User',
      entityId: user.id,
      metadata: {
        email: dto.email,
        role: dto.role,
        firstName: dto.firstName,
        lastName: dto.lastName,
      },
      ipAddress,
      userAgent,
    });
    return user;
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'Cambiar estado de usuario (admin)' })
  @ApiParam({ name: 'id' })
  @ApiBody({ type: UpdateUserStatusDto })
  @ApiResponse({ status: 200, description: 'Usuario actualizado', type: UserResponseDto })
  @ApiResponse({ status: 403, description: 'Solo ADMIN o SUPERADMIN' })
  @ApiResponse({ status: 404, description: 'Usuario no encontrado' })
  async updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateUserStatusDto,
    @CurrentUser() actor: UserResponse,
    @Req() req: Request,
  ): Promise<UserResponse> {
    const user = await this.usersService.updateStatus(id, dto, actor);
    const { ipAddress, userAgent } = getRequestMetadata(req);
    await this.audit.log({
      actor,
      action: 'user.status.update',
      entity: 'User',
      entityId: user.id,
      metadata: { status: dto.status },
      ipAddress,
      userAgent,
    });
    return user;
  }
}
