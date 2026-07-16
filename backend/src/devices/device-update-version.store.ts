/**
 * Contador monotónico en memoria por deviceId (F3).
 * Solo desempata eventos WS dentro del runtime actual del proceso.
 * Se reinicia si el backend reinicia.
 */
export class DeviceUpdateVersionStore {
  private readonly versions = new Map<string, number>();

  /** Incrementa y devuelve la siguiente version para el deviceId. */
  next(deviceId: string): number {
    const version = (this.versions.get(deviceId) ?? 0) + 1;
    this.versions.set(deviceId, version);
    return version;
  }

  /** Versión actual sin incrementar (útil en tests). */
  current(deviceId: string): number {
    return this.versions.get(deviceId) ?? 0;
  }
}
