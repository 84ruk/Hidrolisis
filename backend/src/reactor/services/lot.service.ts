import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { LotStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateLotDto, CreateRecipeDto, UpdateLotStatusDto, UpdateRecipeDto } from '../dto/reactor.dto';

const ALLOWED_TRANSITIONS: Record<LotStatus, LotStatus[]> = {
  [LotStatus.IDLE]: [LotStatus.RUNNING, LotStatus.ABORTED],
  [LotStatus.RUNNING]: [LotStatus.COMPLETED, LotStatus.ABORTED],
  [LotStatus.COMPLETED]: [],
  [LotStatus.ABORTED]: [],
};

@Injectable()
export class LotService {
  constructor(private readonly prisma: PrismaService) {}

  // ── Recipes ──────────────────────────────────────────────

  createRecipe(dto: CreateRecipeDto) {
    return this.prisma.reactorRecipe.create({
      data: { ...dto, version: 1, isLatest: true, baseId: null },
    });
  }

  /**
   * Devuelve solo la versión más reciente de cada familia de recetas.
   */
  findAllRecipes() {
    return this.prisma.reactorRecipe.findMany({
      where: { isLatest: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOneRecipe(id: string) {
    const recipe = await this.prisma.reactorRecipe.findUnique({ where: { id } });
    if (!recipe) throw new NotFoundException(`Recipe ${id} not found`);
    return recipe;
  }

  /**
   * Historial de versiones de una receta (por id de cualquier versión de la familia).
   */
  async findRecipeHistory(id: string) {
    const recipe = await this.findOneRecipe(id);
    const familyRoot = recipe.baseId ?? recipe.id;
    return this.prisma.reactorRecipe.findMany({
      where: { OR: [{ id: familyRoot }, { baseId: familyRoot }] },
      orderBy: { version: 'asc' },
    });
  }

  /**
   * Edita una receta.
   * - Si no tiene lotes asociados → edición in-place.
   * - Si ya tiene lotes → crea una nueva versión y marca la anterior como no-latest.
   */
  async updateRecipe(id: string, dto: UpdateRecipeDto) {
    const recipe = await this.findOneRecipe(id);

    if (!recipe.isLatest) {
      throw new BadRequestException(
        `Recipe ${id} is version ${recipe.version} and no longer the latest. Edit the latest version instead.`,
      );
    }

    const lotsCount = await this.prisma.reactorLot.count({ where: { recipeId: id } });

    if (lotsCount === 0) {
      // Sin lotes: edición in-place
      return this.prisma.reactorRecipe.update({ where: { id }, data: dto });
    }

    // Con lotes: nueva versión inmutable
    const familyRoot = recipe.baseId ?? recipe.id;

    const [, newVersion] = await this.prisma.$transaction([
      // Marcar versión anterior como no-latest
      this.prisma.reactorRecipe.update({ where: { id }, data: { isLatest: false } }),
      // Crear nueva versión
      this.prisma.reactorRecipe.create({
        data: {
          baseId: familyRoot,
          version: recipe.version + 1,
          isLatest: true,
          name: dto.name ?? recipe.name,
          targetTempC: dto.targetTempC ?? recipe.targetTempC,
          pHMin: dto.pHMin ?? recipe.pHMin,
          pHMax: dto.pHMax ?? recipe.pHMax,
          reactionDurationMin: dto.reactionDurationMin ?? recipe.reactionDurationMin,
          inactivationTempC: dto.inactivationTempC ?? recipe.inactivationTempC,
          inactivationDurationMin: dto.inactivationDurationMin ?? recipe.inactivationDurationMin,
        },
      }),
    ]);

    return newVersion;
  }

  // ── Lots ─────────────────────────────────────────────────

  async createLot(dto: CreateLotDto) {
    const recipe = await this.prisma.reactorRecipe.findUnique({ where: { id: dto.recipeId } });
    if (!recipe) throw new NotFoundException(`Recipe ${dto.recipeId} not found`);
    if (!recipe.isLatest) {
      throw new BadRequestException(
        `Recipe ${dto.recipeId} is not the latest version. Use the latest version to create a lot.`,
      );
    }
    return this.prisma.reactorLot.create({ data: { recipeId: dto.recipeId, notes: dto.notes } });
  }

  findAllLots() {
    return this.prisma.reactorLot.findMany({
      include: { recipe: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOneLot(id: string) {
    const lot = await this.prisma.reactorLot.findUnique({
      where: { id },
      include: {
        recipe: true,
        telemetry: { orderBy: { timestamp: 'desc' }, take: 200 },
        alarms: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!lot) throw new NotFoundException(`Lot ${id} not found`);
    return lot;
  }

  async updateLotStatus(id: string, dto: UpdateLotStatusDto) {
    const lot = await this.prisma.reactorLot.findUnique({ where: { id } });
    if (!lot) throw new NotFoundException(`Lot ${id} not found`);

    const target = dto.status;
    const current = lot.status;

    if (target === current) {
      const idempotentPatch = this.buildIdempotentPatch(lot, target);
      if (!idempotentPatch) return lot;
      return this.prisma.reactorLot.update({
        where: { id },
        data: idempotentPatch,
      });
    }

    if (!this.isAllowedTransition(current, target)) {
      throw new BadRequestException(
        `Invalid status transition: ${current} → ${target}`,
      );
    }

    const updatePatch = this.buildTransitionPatch(lot, target);
    return this.prisma.reactorLot.update({
      where: { id },
      data: updatePatch,
    });
  }

  private isAllowedTransition(current: LotStatus, target: LotStatus): boolean {
    return ALLOWED_TRANSITIONS[current].includes(target);
  }

  private buildTransitionPatch(
    lot: { startedAt: Date | null },
    target: LotStatus,
  ): { status: LotStatus; startedAt?: Date; completedAt?: Date } {
    const patch: { status: LotStatus; startedAt?: Date; completedAt?: Date } = { status: target };

    if (target === LotStatus.RUNNING && !lot.startedAt) {
      patch.startedAt = new Date();
    }

    if (target === LotStatus.COMPLETED || target === LotStatus.ABORTED) {
      patch.completedAt = new Date();
    }

    return patch;
  }

  private buildIdempotentPatch(
    lot: { startedAt: Date | null; completedAt: Date | null },
    target: LotStatus,
  ): { startedAt?: Date; completedAt?: Date } | null {
    if (target === LotStatus.RUNNING && !lot.startedAt) {
      return { startedAt: new Date() };
    }

    if ((target === LotStatus.COMPLETED || target === LotStatus.ABORTED) && !lot.completedAt) {
      return { completedAt: new Date() };
    }

    return null;
  }
}
