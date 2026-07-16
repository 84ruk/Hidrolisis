import { resolveTenantIdForDevice } from '../../src/common/utils/resolve-device-tenant';

describe('resolveTenantIdForDevice (F3)', () => {
  const mockPrisma = {
    device: {
      findUnique: jest.fn(),
    },
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('devuelve tenantId del device', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({ tenantId: 'tenant-a' });

    const result = await resolveTenantIdForDevice(mockPrisma as never, 'reactor-001');

    expect(result).toBe('tenant-a');
    expect(mockPrisma.device.findUnique).toHaveBeenCalledWith({
      where: { deviceId: 'reactor-001' },
      select: { tenantId: true },
    });
  });

  it('devuelve null si el device no existe', async () => {
    mockPrisma.device.findUnique.mockResolvedValue(null);

    const result = await resolveTenantIdForDevice(mockPrisma as never, 'missing');

    expect(result).toBeNull();
  });

  it('devuelve null si el device no tiene tenant', async () => {
    mockPrisma.device.findUnique.mockResolvedValue({ tenantId: null });

    const result = await resolveTenantIdForDevice(mockPrisma as never, 'reactor-001');

    expect(result).toBeNull();
  });
});
