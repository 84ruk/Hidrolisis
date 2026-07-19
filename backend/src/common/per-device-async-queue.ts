import { Injectable, Logger } from '@nestjs/common';

/**
 * Serializa trabajos async por deviceId (in-process).
 * Réplicas distintas se coordinan con FOR UPDATE en la transacción del trabajo.
 *
 * Contrato T047:
 * - errores no rompen la cadena;
 * - delete solo si el tail que termina sigue siendo el actual;
 * - sin mutex global entre dispositivos.
 */
@Injectable()
export class PerDeviceAsyncQueue {
  private readonly logger = new Logger(PerDeviceAsyncQueue.name);
  private readonly tails = new Map<string, Promise<unknown>>();

  enqueue<T>(deviceId: string, work: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(deviceId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => work())
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `PerDeviceAsyncQueue work failed device="${deviceId}": ${message}`,
        );
        throw err;
      });

    this.tails.set(deviceId, next);

    void next
      .finally(() => {
        if (this.tails.get(deviceId) === next) {
          this.tails.delete(deviceId);
        }
      })
      .catch(() => undefined);

    return next as Promise<T>;
  }
}
