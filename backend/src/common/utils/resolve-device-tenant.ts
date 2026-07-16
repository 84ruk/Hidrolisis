import { PrismaService } from '../../prisma/prisma.service';

/**
 * Resuelve tenantId de emisión WS desde Device.tenantId (F3).
 * Device inexistente o sin tenant → null (solo superadmin).
 */
export async function resolveTenantIdForDevice(
  prisma: PrismaService,
  deviceId: string,
): Promise<string | null> {
  const device = await prisma.device.findUnique({
    where: { deviceId },
    select: { tenantId: true },
  });
  return device?.tenantId ?? null;
}
