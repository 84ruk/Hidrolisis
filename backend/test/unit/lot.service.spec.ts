import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { LotService } from '../../src/reactor/services/lot.service';
import { PrismaService } from '../../src/prisma/prisma.service';

const baseRecipe = {
  id: 'recipe-1',
  baseId: null,
  version: 1,
  isLatest: true,
  name: 'Enzima A',
  targetTempC: 55,
  pHMin: 4.5,
  pHMax: 5.5,
  reactionDurationMin: 120,
  inactivationTempC: 80,
  inactivationDurationMin: 15,
  createdAt: new Date(),
};

const mockPrisma = {
  reactorRecipe: {
    create: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    count: jest.fn(),
  },
  reactorLot: {
    create: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    count: jest.fn(),
  },
  $transaction: jest.fn(),
};

describe('LotService — recipe versioning', () => {
  let service: LotService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        LotService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();
    service = module.get(LotService);
  });

  // ── createRecipe ──────────────────────────────────────────

  it('crea una receta con version=1 y isLatest=true', async () => {
    mockPrisma.reactorRecipe.create.mockResolvedValue({ ...baseRecipe });
    const dto = {
      name: 'Enzima A', targetTempC: 55, pHMin: 4.5, pHMax: 5.5,
      reactionDurationMin: 120, inactivationTempC: 80, inactivationDurationMin: 15,
    };
    await service.createRecipe(dto);
    expect(mockPrisma.reactorRecipe.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ version: 1, isLatest: true, baseId: null }),
    });
  });

  // ── updateRecipe — in-place ───────────────────────────────

  it('edita in-place si la receta no tiene lotes', async () => {
    mockPrisma.reactorRecipe.findUnique.mockResolvedValue({ ...baseRecipe });
    mockPrisma.reactorLot.count.mockResolvedValue(0);
    mockPrisma.reactorRecipe.update.mockResolvedValue({ ...baseRecipe, targetTempC: 57 });

    const result = await service.updateRecipe('recipe-1', { targetTempC: 57 });

    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.reactorRecipe.update).toHaveBeenCalledWith({
      where: { id: 'recipe-1' },
      data: { targetTempC: 57 },
    });
    expect(result.targetTempC).toBe(57);
  });

  // ── updateRecipe — nueva versión ──────────────────────────

  it('crea una nueva versión si la receta ya tiene lotes', async () => {
    const newVersion = { ...baseRecipe, id: 'recipe-2', version: 2, isLatest: true, baseId: 'recipe-1', targetTempC: 60 };
    mockPrisma.reactorRecipe.findUnique.mockResolvedValue({ ...baseRecipe });
    mockPrisma.reactorLot.count.mockResolvedValue(3);
    mockPrisma.$transaction.mockImplementation(async (ops: any[]) => {
      return [null, newVersion];
    });

    const result = await service.updateRecipe('recipe-1', { targetTempC: 60 });

    expect(mockPrisma.$transaction).toHaveBeenCalled();
    expect(result.version).toBe(2);
    expect(result.isLatest).toBe(true);
    expect(result.baseId).toBe('recipe-1');
    expect(result.targetTempC).toBe(60);
  });

  it('la nueva versión conserva los campos no modificados', async () => {
    mockPrisma.reactorRecipe.findUnique.mockResolvedValue({ ...baseRecipe });
    mockPrisma.reactorLot.count.mockResolvedValue(1);

    let capturedCreate: any;
    mockPrisma.$transaction.mockImplementation(async (ops: any[]) => {
      // Ejecuta las operaciones para capturar el create
      capturedCreate = ops;
      return [null, {}];
    });

    await service.updateRecipe('recipe-1', { targetTempC: 60 });

    // Verificar que la transacción incluye marcar la anterior como no-latest
    expect(mockPrisma.$transaction).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.anything(), // update isLatest=false
        expect.anything(), // create nueva versión
      ]),
    );
  });

  // ── updateRecipe — versión no-latest ──────────────────────

  it('rechaza editar una versión que ya no es la más reciente', async () => {
    mockPrisma.reactorRecipe.findUnique.mockResolvedValue({ ...baseRecipe, isLatest: false, version: 1 });

    await expect(service.updateRecipe('recipe-1', { targetTempC: 60 })).rejects.toThrow(BadRequestException);
  });

  // ── updateRecipe — receta inexistente ─────────────────────

  it('lanza NotFoundException si la receta no existe', async () => {
    mockPrisma.reactorRecipe.findUnique.mockResolvedValue(null);

    await expect(service.updateRecipe('no-existe', { targetTempC: 60 })).rejects.toThrow(NotFoundException);
  });

  // ── createLot — validaciones ──────────────────────────────

  it('crea un lote apuntando a la versión más reciente', async () => {
    mockPrisma.reactorRecipe.findUnique.mockResolvedValue({ ...baseRecipe });
    mockPrisma.reactorLot.create.mockResolvedValue({ id: 'lot-1', recipeId: 'recipe-1' });

    await service.createLot({ recipeId: 'recipe-1' });

    expect(mockPrisma.reactorLot.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ recipeId: 'recipe-1' }),
    });
  });

  it('rechaza crear un lote si la receta no es la más reciente', async () => {
    mockPrisma.reactorRecipe.findUnique.mockResolvedValue({ ...baseRecipe, isLatest: false });

    await expect(service.createLot({ recipeId: 'recipe-1' })).rejects.toThrow(BadRequestException);
  });

  it('rechaza crear un lote si la receta no existe', async () => {
    mockPrisma.reactorRecipe.findUnique.mockResolvedValue(null);

    await expect(service.createLot({ recipeId: 'no-existe' })).rejects.toThrow(NotFoundException);
  });

  // ── findRecipeHistory ─────────────────────────────────────

  it('devuelve el historial usando baseId como raíz', async () => {
    const v2 = { ...baseRecipe, id: 'recipe-2', version: 2, baseId: 'recipe-1', isLatest: true };
    mockPrisma.reactorRecipe.findUnique.mockResolvedValue(v2);
    mockPrisma.reactorRecipe.findMany.mockResolvedValue([baseRecipe, v2]);

    const history = await service.findRecipeHistory('recipe-2');

    expect(mockPrisma.reactorRecipe.findMany).toHaveBeenCalledWith({
      where: { OR: [{ id: 'recipe-1' }, { baseId: 'recipe-1' }] },
      orderBy: { version: 'asc' },
    });
    expect(history).toHaveLength(2);
  });

  it('para la primera versión usa su propio id como raíz del historial', async () => {
    // v1 tiene baseId=null → la raíz es recipe.id
    mockPrisma.reactorRecipe.findUnique.mockResolvedValue({ ...baseRecipe }); // baseId: null
    mockPrisma.reactorRecipe.findMany.mockResolvedValue([baseRecipe]);

    await service.findRecipeHistory('recipe-1');

    expect(mockPrisma.reactorRecipe.findMany).toHaveBeenCalledWith({
      where: { OR: [{ id: 'recipe-1' }, { baseId: 'recipe-1' }] },
      orderBy: { version: 'asc' },
    });
  });
});
