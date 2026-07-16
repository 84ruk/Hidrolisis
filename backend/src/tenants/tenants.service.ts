import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { TenantStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EmqxApiService } from '../emqx/emqx-api.service';
import { CreateTenantDto, UpdateTenantDto } from './dto/tenant.dto';

@Injectable()
export class TenantsService {
  private readonly logger = new Logger(TenantsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emqx: EmqxApiService,
  ) {}

  findAll() {
    return this.prisma.tenant.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, name: true, slug: true, status: true,
        createdAt: true, updatedAt: true,
        _count: { select: { users: true, devices: true } },
      },
    });
  }

  async findOne(id: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id },
      select: {
        id: true, name: true, slug: true, status: true,
        createdAt: true, updatedAt: true,
        _count: { select: { users: true, devices: true } },
      },
    });
    if (!tenant) throw new NotFoundException(`Tenant ${id} not found`);
    return tenant;
  }

  async create(dto: CreateTenantDto) {
    const existing = await this.prisma.tenant.findUnique({ where: { slug: dto.slug } });
    if (existing) throw new ConflictException(`Tenant slug "${dto.slug}" is already taken`);

    return this.prisma.tenant.create({
      data: { name: dto.name, slug: dto.slug },
      select: { id: true, name: true, slug: true, status: true, createdAt: true, updatedAt: true },
    });
  }

  async update(id: string, dto: UpdateTenantDto) {
    const current = await this.findOne(id);
    const updated = await this.prisma.tenant.update({
      where: { id },
      data: dto,
      select: { id: true, name: true, slug: true, status: true, createdAt: true, updatedAt: true },
    });

    // Si el tenant pasa a SUSPENDED o DELETED → desconectar sus devices del broker
    const wasActive = current.status === TenantStatus.ACTIVE;
    const nowInactive =
      dto.status === TenantStatus.SUSPENDED || dto.status === TenantStatus.DELETED;

    if (wasActive && nowInactive) {
      this.logger.warn(
        `Tenant "${updated.slug}" cambió a ${dto.status} — desconectando devices del broker MQTT`,
      );
      const devices = await this.prisma.device.findMany({
        where: { tenantId: id },
        select: { deviceId: true },
      });
      const deviceIds = devices.map((d) => d.deviceId);
      // Best-effort: no bloquea la respuesta si EMQX no está disponible
      this.emqx.kickTenantDevices(deviceIds).catch((err) => {
        this.logger.error(
          `Error al desconectar devices del tenant "${updated.slug}": ${err instanceof Error ? err.message : err}`,
        );
      });
    }

    return updated;
  }

  /**
   * Asigna un usuario a un tenant.
   * Solo SUPERADMIN debe llamar a este método.
   */
  async assignUser(tenantId: string, userId: string) {
    await this.findOne(tenantId);
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException(`User ${userId} not found`);
    return this.prisma.user.update({
      where: { id: userId },
      data: { tenantId },
      select: { id: true, email: true, role: true, tenantId: true },
    });
  }

  /**
   * Asigna un dispositivo a un tenant.
   * Solo SUPERADMIN debe llamar a este método.
   */
  async assignDevice(tenantId: string, deviceId: string) {
    await this.findOne(tenantId);
    const device = await this.prisma.device.findUnique({ where: { deviceId } });
    if (!device) throw new NotFoundException(`Device ${deviceId} not found`);
    return this.prisma.device.update({
      where: { deviceId },
      data: { tenantId },
      select: { id: true, deviceId: true, label: true, tenantId: true },
    });
  }

  /**
   * Devuelve el slug de un tenant por id. Lanza NotFoundException si no existe.
   * Útil para construir ACLs MQTT (F5-C).
   */
  async getSlug(tenantId: string): Promise<string> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { slug: true, status: true },
    });
    if (!tenant) throw new NotFoundException(`Tenant ${tenantId} not found`);
    if (tenant.status === TenantStatus.SUSPENDED || tenant.status === TenantStatus.DELETED) {
      throw new NotFoundException(`Tenant ${tenantId} is not active`);
    }
    return tenant.slug;
  }
}
