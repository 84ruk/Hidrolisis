import { IsOptional, IsString } from 'class-validator';

/**
 * Body que EMQX envía a POST /mqtt/auth para autenticar una conexión.
 * Ref: https://docs.emqx.com/en/emqx/latest/access-control/authn/http.html
 */
export class MqttAuthCallbackDto {
  @IsString() username!: string;
  @IsString() password!: string;
  @IsOptional() @IsString() clientid?: string;
  @IsOptional() @IsString() peerhost?: string;
}

/**
 * Body que EMQX envía a POST /mqtt/acl para verificar permisos de topic.
 * Ref: https://docs.emqx.com/en/emqx/latest/access-control/authz/http.html
 */
export class MqttAclCallbackDto {
  @IsString() username!: string;
  @IsOptional() @IsString() clientid?: string;
  @IsString() topic!: string;
  /** 'publish' | 'subscribe' | 'all' */
  @IsString() action!: string;
}
