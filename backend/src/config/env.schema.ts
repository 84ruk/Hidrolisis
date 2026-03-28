import * as Joi from 'joi';

export const envSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  PORT: Joi.number().default(3000),
  DATABASE_URL: Joi.string().required(),
  JWT_SECRET: Joi.string().required(),
  JWT_ACCESS_EXPIRATION: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRATION: Joi.string().default('7d'),
  RESET_TOKEN_EXPIRATION_MINUTES: Joi.number().default(60),
  RESET_PASSWORD_BASE_URL: Joi.string().optional(),
  DATABASE_URL_TEST: Joi.string().optional(),
  JWT_SECRET_TEST: Joi.string().optional(),
  COOKIE_SAME_SITE: Joi.string().valid('lax', 'strict', 'none').default('lax'),
  COOKIE_SECURE: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .optional(),
  ALLOW_PUBLIC_REGISTRATION: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(false),
  MQTT_BROKER_URL: Joi.string().default('mqtt://localhost:1883'),
  MQTT_CLIENT_ID: Joi.string().default('reactor-backend'),
  REACTOR_DEVICE_ID: Joi.string().default('reactor-001'),
  CONFIG_ACK_TIMEOUT_MS: Joi.number().integer().min(5_000).default(120_000),
  CONFIG_RETRY_INTERVAL_MS: Joi.number().integer().min(5_000).default(60_000),
  CONFIG_RETRY_MAX: Joi.number().integer().min(0).default(5),
  CONFIG_RETRY_BACKOFF_BASE_MS: Joi.number().integer().min(5_000).default(120_000),
  CONFIG_RETRY_BACKOFF_MAX_MS: Joi.number().integer().min(5_000).default(900_000),
  REQUIRE_CONFIG_HASH_ACK: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(false),
  // Credenciales MQTT. Opcionales para entorno de desarrollo sin auth.
  // Requeridas cuando Mosquitto tiene allow_anonymous false.
  MQTT_USERNAME: Joi.string().optional(),
  MQTT_PASSWORD: Joi.string().optional(),
});
