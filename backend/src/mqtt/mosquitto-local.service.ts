import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/**
 * Gestiona usuarios en una instancia local de Mosquitto que corre en Docker.
 *
 * Solo opera cuando MQTT_LOCAL_DOCKER_CONTAINER está configurado.
 * Útil en desarrollo local como alternativa a ejecutar setup-mqtt-auth.sh manualmente.
 *
 * En producción (con EMQX Cloud), esta variable debe quedar vacía y el servicio
 * operará como no-op.
 *
 * Usa `docker exec` con `execFile` (sin shell) para evitar inyección de comandos.
 * El archivo passwd en el contenedor se asume en /mosquitto/config/passwd.
 */
@Injectable()
export class MosquittoLocalService {
  private readonly logger = new Logger(MosquittoLocalService.name);

  private readonly container: string | undefined;

  private static readonly PASSWD_FILE = '/mosquitto/config/passwd';

  constructor(private readonly config: ConfigService) {
    this.container = config.get<string>('mqtt.localDockerContainer') || undefined;

    if (this.container) {
      this.logger.log(
        `Mosquitto local habilitado — contenedor: "${this.container}"`,
      );
    } else {
      this.logger.log(
        'Mosquitto local deshabilitado (MQTT_LOCAL_DOCKER_CONTAINER no configurado)',
      );
    }
  }

  /**
   * Crea o actualiza la contraseña del dispositivo en el passwd file de Mosquitto.
   *
   * Equivalente al comando:
   *   docker exec <container> mosquitto_passwd -b /mosquitto/config/passwd <deviceId> <secret>
   *
   * Best-effort: registra el error pero no lanza excepción si falla.
   * Si el contenedor no responde, el usuario puede ejecutar setup-mqtt-auth.sh manualmente.
   */
  async syncDeviceUser(deviceId: string, plaintextSecret: string): Promise<void> {
    if (!this.container) return;

    try {
      await execFileAsync('docker', [
        'exec',
        this.container,
        'mosquitto_passwd',
        '-b',
        MosquittoLocalService.PASSWD_FILE,
        deviceId,
        plaintextSecret,
      ]);
      await this.reloadPasswordFile();
      this.logger.log(`Mosquitto local: contraseña actualizada para "${deviceId}"`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Mosquitto local: no se pudo actualizar contraseña para "${deviceId}": ${msg}. ` +
          `Ejecuta setup-mqtt-auth.sh manualmente si el dispositivo no puede conectarse.`,
      );
    }
  }

  /**
   * Elimina el usuario del dispositivo del passwd file de Mosquitto.
   *
   * Equivalente al comando:
   *   docker exec <container> mosquitto_passwd -D /mosquitto/config/passwd <deviceId>
   *
   * Best-effort: registra el error pero no lanza excepción si falla.
   */
  async deleteDeviceUser(deviceId: string): Promise<void> {
    if (!this.container) return;

    try {
      await execFileAsync('docker', [
        'exec',
        this.container,
        'mosquitto_passwd',
        '-D',
        MosquittoLocalService.PASSWD_FILE,
        deviceId,
      ]);
      await this.reloadPasswordFile();
      this.logger.log(`Mosquitto local: usuario "${deviceId}" eliminado`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Mosquitto local: no se pudo eliminar usuario "${deviceId}": ${msg}`,
      );
    }
  }

  /**
   * Mosquitto cachea password_file en memoria. Tras mosquitto_passwd hay que
   * enviar SIGHUP al proceso del broker para que recargue credenciales sin restart.
   */
  private async reloadPasswordFile(): Promise<void> {
    if (!this.container) return;

    await execFileAsync('docker', ['exec', this.container, 'kill', '-HUP', '1']);
  }
}
