import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { OtaService } from './ota.service';
import { OtaStatusCoordinator } from './ota-status.coordinator';

/**
 * Scheduler T025 separado (T047a): evita ciclo OtaService ↔ OtaStatusCoordinator.
 * No solapa ticks del intervalo.
 */
@Injectable()
export class OtaConfirmationWatchdog implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OtaConfirmationWatchdog.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly ota: OtaService,
    private readonly coordinator: OtaStatusCoordinator,
  ) {}

  onModuleInit(): void {
    const intervalMs = this.ota.getConfirmWatchdogIntervalMs();
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref?.();
    this.logger.log(
      `OTA confirm watchdog cada ${intervalMs}ms; timeout remoto=${this.ota.getRemoteConfirmTimeoutMs()}ms`,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async tick(now: Date = new Date()): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;
    try {
      const candidates = await this.ota.findExpiredPendingConfirmations(now);
      let expired = 0;
      for (const row of candidates) {
        const ok = await this.coordinator.applyWatchdogTimeout(row, now);
        if (ok) expired += 1;
      }
      return expired;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`OTA watchdog tick failed: ${message}`);
      return 0;
    } finally {
      this.running = false;
    }
  }
}
