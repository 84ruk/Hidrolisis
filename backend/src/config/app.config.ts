import { envSchema } from './env.schema';
import { isClaimSecretStrictValid } from '../provision/claim-token.utils';

export default () => {
  const { error, value } = envSchema.validate(process.env, { stripUnknown: true });
  if (error) {
    throw new Error(`Config validation failed: ${error.message}`);
  }
  if (value.CLAIM_STRICT === true && !isClaimSecretStrictValid(value.CLAIM_SECRET as string | undefined)) {
    throw new Error(
      'CLAIM_STRICT=true requires CLAIM_SECRET with at least 32 characters in any NODE_ENV',
    );
  }
  // Prod: lifecycle enable exige HTTP auth MQTT configurado (EMQX → Nest).
  if (
    value.NODE_ENV === 'production' &&
    value.CREDENTIAL_LIFECYCLE_ENABLED === true
  ) {
    const httpAuth = value.MQTT_HTTP_AUTH_SECRET as string | undefined;
    if (!httpAuth || httpAuth.length < 32) {
      throw new Error(
        'CREDENTIAL_LIFECYCLE_ENABLED=true in production requires MQTT_HTTP_AUTH_SECRET (≥32 chars)',
      );
    }
  }
  return {
    PORT: value.PORT,
    NODE_ENV: value.NODE_ENV,
    DATABASE_URL: value.DATABASE_URL,
    JWT_SECRET: value.JWT_SECRET,
    JWT_ACCESS_EXPIRATION: value.JWT_ACCESS_EXPIRATION,
    JWT_REFRESH_EXPIRATION: value.JWT_REFRESH_EXPIRATION,
    RESET_TOKEN_EXPIRATION_MINUTES: value.RESET_TOKEN_EXPIRATION_MINUTES,
    RESET_PASSWORD_BASE_URL: value.RESET_PASSWORD_BASE_URL || 'http://localhost:3000',
    COOKIE_SAME_SITE: value.COOKIE_SAME_SITE,
    ALLOW_PUBLIC_REGISTRATION: value.ALLOW_PUBLIC_REGISTRATION,
    COOKIE_SECURE:
      typeof value.COOKIE_SECURE === 'boolean'
        ? value.COOKIE_SECURE
        : value.NODE_ENV === 'production',
    mqtt: {
      brokerUrl: value.MQTT_BROKER_URL,
      clientId: value.MQTT_CLIENT_ID,
      username: value.MQTT_USERNAME as string | undefined,
      password: value.MQTT_PASSWORD as string | undefined,
      httpAuthSecret: value.MQTT_HTTP_AUTH_SECRET as string | undefined,
      localDockerContainer: value.MQTT_LOCAL_DOCKER_CONTAINER as string | undefined,
      deviceHost: value.MQTT_DEVICE_HOST as string,
      devicePort: value.MQTT_DEVICE_PORT as number,
    },
    provisioning: {
      codeExpirationMinutes: value.PROVISIONING_CODE_EXPIRATION_MINUTES as number,
      claimSecret: (value.CLAIM_SECRET as string | undefined) || undefined,
      claimStrict: value.CLAIM_STRICT as boolean,
    },
    frontendUrl: value.FRONTEND_URL as string,
    emqx: {
      apiUrl:    value.EMQX_API_URL    as string | undefined,
      apiKey:    value.EMQX_API_KEY    as string | undefined,
      apiSecret: value.EMQX_API_SECRET as string | undefined,
      authId:    value.EMQX_AUTH_ID    as string,
    },
    reactor: {
      deviceId: value.REACTOR_DEVICE_ID,
    },
    ota: {
      storagePath:        value.OTA_STORAGE_PATH as string | undefined,
      baseUrl:            value.OTA_BASE_URL as string,
      tokenExpiryMinutes: value.OTA_TOKEN_EXPIRY_MINUTES as number,
    },
    credentialLifecycle: {
      enabled: value.CREDENTIAL_LIFECYCLE_ENABLED as boolean,
    },
    CONFIG_ACK_TIMEOUT_MS: value.CONFIG_ACK_TIMEOUT_MS,
    CONFIG_RETRY_INTERVAL_MS: value.CONFIG_RETRY_INTERVAL_MS,
    CONFIG_RETRY_MAX: value.CONFIG_RETRY_MAX,
    CONFIG_RETRY_BACKOFF_BASE_MS: value.CONFIG_RETRY_BACKOFF_BASE_MS,
    CONFIG_RETRY_BACKOFF_MAX_MS: value.CONFIG_RETRY_BACKOFF_MAX_MS,
    REQUIRE_CONFIG_HASH_ACK: value.REQUIRE_CONFIG_HASH_ACK,
    ALERT_RETENTION_DAYS: value.ALERT_RETENTION_DAYS,
    ALERT_CLEANUP_INTERVAL_MS: value.ALERT_CLEANUP_INTERVAL_MS,
    REQUIRE_DEVICE_SECRET: value.REQUIRE_DEVICE_SECRET,
    MAIL_ENABLED: value.MAIL_ENABLED,
    MAIL_HOST: value.MAIL_HOST,
    MAIL_PORT: value.MAIL_PORT,
    MAIL_SECURE: value.MAIL_SECURE,
    MAIL_USER: value.MAIL_USER,
    MAIL_PASS: value.MAIL_PASS,
    MAIL_FROM: value.MAIL_FROM,
    MAIL_FROM_NAME: value.MAIL_FROM_NAME,
    MAIL_REPLY_TO: value.MAIL_REPLY_TO,
    MAIL_FAIL_HARD: value.MAIL_FAIL_HARD,
    throttle: {
      ttlMs:       value.THROTTLE_TTL_MS as number,
      limit:       value.THROTTLE_LIMIT as number,
      authTtlMs:   value.THROTTLE_AUTH_TTL_MS as number,
      authLimit:   value.THROTTLE_AUTH_LIMIT as number,
    },
  };
};
