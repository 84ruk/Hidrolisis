import { envSchema } from './env.schema';

export default () => {
  const { error, value } = envSchema.validate(process.env, { stripUnknown: true });
  if (error) {
    throw new Error(`Config validation failed: ${error.message}`);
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
    },
    reactor: {
      deviceId: value.REACTOR_DEVICE_ID,
    },
    CONFIG_ACK_TIMEOUT_MS: value.CONFIG_ACK_TIMEOUT_MS,
    CONFIG_RETRY_INTERVAL_MS: value.CONFIG_RETRY_INTERVAL_MS,
    CONFIG_RETRY_MAX: value.CONFIG_RETRY_MAX,
    CONFIG_RETRY_BACKOFF_BASE_MS: value.CONFIG_RETRY_BACKOFF_BASE_MS,
    CONFIG_RETRY_BACKOFF_MAX_MS: value.CONFIG_RETRY_BACKOFF_MAX_MS,
    REQUIRE_CONFIG_HASH_ACK: value.REQUIRE_CONFIG_HASH_ACK,
  };
};
