import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Cliente para la REST API de EMQX Cloud v5.
 *
 * Gestiona usuarios del autenticador built-in (password_based:built_in_database).
 * Si EMQX_API_URL no está configurado, todos los métodos son no-op (dev local con Mosquitto).
 *
 * Autenticación: Basic Auth con App ID y App Secret del Deployment API Key.
 * Ref: https://docs.emqx.com/en/emqx/latest/admin/api.html
 */
@Injectable()
export class EmqxApiService {
  private readonly logger = new Logger(EmqxApiService.name);

  private readonly enabled: boolean;
  private readonly baseUrl: string;
  private readonly authHeader: string;
  private readonly authId: string;

  constructor(private readonly config: ConfigService) {
    const apiUrl    = config.get<string>('emqx.apiUrl')    ?? '';
    const apiKey    = config.get<string>('emqx.apiKey')    ?? '';
    const apiSecret = config.get<string>('emqx.apiSecret') ?? '';
    this.authId     = config.get<string>('emqx.authId')    ?? 'password_based:built_in_database';

    this.enabled = Boolean(apiUrl && apiKey && apiSecret);
    this.baseUrl = apiUrl.replace(/\/$/, '');
    this.authHeader = `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString('base64')}`;

    if (this.enabled) {
      this.logger.log(`EMQX API configurada → ${this.baseUrl} (auth: ${this.authId})`);
    } else {
      this.logger.log('EMQX API no configurada — operando en modo local (Mosquitto)');
    }
  }

  /**
   * Crea o actualiza el usuario MQTT de un device en EMQX.
   *
   * Estrategia upsert:
   *   1. Intenta PUT (actualizar password) → éxito → listo.
   *   2. Si 404 (no existe aún) → POST (crear usuario).
   *   3. Cualquier otro error → lanza excepción (no tocar BD).
   *
   * Llamar ANTES de actualizar la BD para garantizar consistencia:
   * si EMQX falla, la rotación se cancela sin dejar estado inconsistente.
   */
  async syncDeviceUser(deviceId: string, plaintextSecret: string): Promise<void> {
    if (!this.enabled) return;

    const usersBase = `${this.baseUrl}/authentication/${encodeURIComponent(this.authId)}/users`;

    // Intenta actualizar primero (el usuario ya existe)
    const putRes = await this.request('PUT', `${usersBase}/${encodeURIComponent(deviceId)}`, {
      password: plaintextSecret,
    });

    if (putRes.ok) {
      this.logger.log(`EMQX: usuario "${deviceId}" actualizado`);
      return;
    }

    if (putRes.status === 404) {
      // El usuario no existe — lo creamos
      const postRes = await this.request('POST', usersBase, {
        user_id: deviceId,
        password: plaintextSecret,
        is_superuser: false,
      });

      if (!postRes.ok) {
        const body = await postRes.text();
        this.logger.error(`EMQX: error al crear usuario "${deviceId}" [${postRes.status}]: ${body}`);
        throw new InternalServerErrorException(
          `No se pudo registrar el dispositivo en EMQX (${postRes.status}). Intenta de nuevo.`,
        );
      }

      this.logger.log(`EMQX: usuario "${deviceId}" creado`);
      return;
    }

    const body = await putRes.text();
    this.logger.error(`EMQX: error al actualizar usuario "${deviceId}" [${putRes.status}]: ${body}`);
    throw new InternalServerErrorException(
      `No se pudo actualizar el dispositivo en EMQX (${putRes.status}). Intenta de nuevo.`,
    );
  }

  /**
   * Desconecta a todos los clientes MQTT de un tenant por sus deviceIds.
   *
   * Llama a DELETE /clients/{deviceId} en EMQX para cada device activo del tenant.
   * Best-effort: si un cliente ya está desconectado (404), se ignora.
   * Se usa cuando un tenant es suspendido o eliminado para forzar reconexión
   * (que fallará en autenticación por el status check del tenant).
   *
   * Solo opera si EMQX está configurado. Con Mosquitto local, las sesiones actuales
   * no se interrumpen — el efecto se aplica en el próximo intento de conexión.
   */
  async kickTenantDevices(deviceIds: string[]): Promise<void> {
    if (!this.enabled || deviceIds.length === 0) return;

    this.logger.log(`EMQX: desconectando ${deviceIds.length} device(s) del tenant suspendido`);

    await Promise.allSettled(
      deviceIds.map(async (deviceId) => {
        const url = `${this.baseUrl}/clients/${encodeURIComponent(deviceId)}`;
        const res = await this.request('DELETE', url);
        if (res.ok || res.status === 404) {
          return;
        }
        const body = await res.text();
        this.logger.warn(
          `EMQX: no se pudo desconectar device "${deviceId}" [${res.status}]: ${body}`,
        );
      }),
    );
  }

  /**
   * Elimina el usuario MQTT del device de EMQX.
   *
   * No lanza si el usuario ya no existe (idempotente).
   * Si falla por otro motivo, registra el error pero no propaga la excepción:
   * el device ya está marcado como isAllowed=false en la BD → la app lo ignora.
   */
  async deleteDeviceUser(deviceId: string): Promise<void> {
    if (!this.enabled) return;

    const url = `${this.baseUrl}/authentication/${encodeURIComponent(this.authId)}/users/${encodeURIComponent(deviceId)}`;
    const res = await this.request('DELETE', url);

    if (res.ok || res.status === 404) {
      this.logger.log(`EMQX: usuario "${deviceId}" eliminado (o ya no existía)`);
      return;
    }

    const body = await res.text();
    this.logger.error(
      `EMQX: no se pudo eliminar usuario "${deviceId}" [${res.status}]: ${body}. ` +
      `El device está revocado en BD pero puede seguir conectándose al broker.`,
    );
    // No lanzamos — la revocación en BD es la fuente de verdad para la app.
  }

  private async request(
    method: string,
    url: string,
    body?: Record<string, unknown>,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: this.authHeader,
      'Content-Type': 'application/json',
    };

    try {
      return await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`EMQX: error de red en ${method} ${url}: ${msg}`);
      throw new InternalServerErrorException(
        `No se pudo conectar con EMQX API. Verifica la conectividad y las credenciales.`,
      );
    }
  }
}
