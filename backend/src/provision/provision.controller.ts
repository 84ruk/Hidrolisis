import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Ip,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ProvisionDeviceDto } from './provision.dto';
import { ProvisionService } from './provision.service';
import { HttpsOnlyGuard } from '../common/guards/https-only.guard';

/**
 * Endpoint público de auto-provisioning para dispositivos ESP32.
 *
 * No requiere autenticación JWT: el dispositivo se autentica con el token
 * de un solo uso generado por un administrador.
 *
 * Seguridad:
 *   - HttpsOnlyGuard: rechaza HTTP plano en producción.
 *   - Rate limiting: perfil auth (5 req/min/IP) — sin @SkipThrottle().
 *   - CSRF: no aplica — ESP32 no envía cookies.
 */
@Controller('provision')
@UseGuards(HttpsOnlyGuard)
export class ProvisionController {
  constructor(private readonly provisionSvc: ProvisionService) {}

  /**
   * El dispositivo entrega macAddress + claimToken.
   * Si es válido, recibe su identidad real y credenciales MQTT.
   *
   * Respuesta: { deviceId, mqttHost, mqttPort, mqttUsername, mqttPassword }
   *
   * El password debe almacenarse en NVS (cifrado) y nunca imprimirse en logs.
   */
  @Post()
  @HttpCode(HttpStatus.OK)
  provision(@Body() dto: ProvisionDeviceDto, @Ip() ip: string) {
    return this.provisionSvc.provision(dto, ip);
  }
}
