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
  ALERT_RETENTION_DAYS: Joi.number().integer().min(1).default(90),
  ALERT_CLEANUP_INTERVAL_MS: Joi.number().integer().min(60_000).default(21600000),
  REQUIRE_DEVICE_SECRET: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(false),
  MAIL_ENABLED: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(false),
  MAIL_HOST: Joi.string().optional(),
  MAIL_PORT: Joi.number().integer().optional(),
  MAIL_SECURE: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .optional(),
  MAIL_USER: Joi.string().optional(),
  MAIL_PASS: Joi.string().optional(),
  MAIL_FROM: Joi.string().email().optional(),
  MAIL_FROM_NAME: Joi.string().optional(),
  MAIL_REPLY_TO: Joi.string().email().optional(),
  MAIL_FAIL_HARD: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(false),
  // Credenciales MQTT. Opcionales para entorno de desarrollo sin auth.
  // Requeridas cuando Mosquitto tiene allow_anonymous false.
  MQTT_USERNAME: Joi.string().optional(),
  MQTT_PASSWORD: Joi.string().optional(),
  // Secret compartido entre el broker (EMQX/mosquitto-go-auth) y NestJS.
  // El broker lo envía como "Authorization: Bearer <secret>" al llamar a /mqtt/auth y /mqtt/acl.
  // Si no está configurado, los endpoints devuelven 404 (deshabilitados).
  // Mínimo 32 caracteres en producción.
  MQTT_HTTP_AUTH_SECRET: Joi.string().min(32).optional(),
  // EMQX Cloud REST API — para gestión automática de usuarios MQTT.
  // Si no se configura, el servicio es un no-op (útil en dev con Mosquitto).
  // EMQX_API_URL  → https://<host>:8443/api/v5
  // EMQX_API_KEY  → App ID del Deployment API Key
  // EMQX_API_SECRET → App Secret del Deployment API Key
  // EMQX_AUTH_ID  → ID del autenticador (default: password_based:built_in_database)
  EMQX_API_URL:    Joi.string().uri().optional(),
  EMQX_API_KEY:    Joi.string().optional(),
  EMQX_API_SECRET: Joi.string().optional(),
  EMQX_AUTH_ID:    Joi.string().default('password_based:built_in_database'),
  // Host y puerto MQTT que el ESP32 usa para conectarse al broker.
  // Puede diferir de MQTT_BROKER_URL (que es la conexión interna del backend).
  // Se devuelve al dispositivo en la respuesta de POST /provision.
  MQTT_DEVICE_HOST: Joi.string().hostname().default('localhost'),
  MQTT_DEVICE_PORT: Joi.number().integer().min(1).max(65535).default(1883),
  // Duración del código de provisioning (en minutos). Default: 15 min.
  PROVISIONING_CODE_EXPIRATION_MINUTES: Joi.number().integer().min(1).default(15),
  // Mosquitto local en Docker — solo para desarrollo sin EMQX.
  // Si está configurado, el backend actualiza el passwd file del contenedor automáticamente
  // al rotar o revocar credenciales (docker exec). En producción dejar vacío.
  // Ejemplo: MQTT_LOCAL_DOCKER_CONTAINER=hacka-mqtt
  MQTT_LOCAL_DOCKER_CONTAINER: Joi.string().optional(),
  // Orígenes permitidos para el WebSocket (comma-separated). Ej: https://app.example.com
  WEBSOCKET_CORS_ORIGINS: Joi.string().optional(),
  // Rate limiting global (todas las rutas)
  THROTTLE_TTL_MS:      Joi.number().integer().min(1000).default(60_000),
  THROTTLE_LIMIT:       Joi.number().integer().min(1).default(100),
  // Rate limiting estricto para rutas de autenticación sensibles
  THROTTLE_AUTH_TTL_MS: Joi.number().integer().min(1000).default(60_000),
  THROTTLE_AUTH_LIMIT:  Joi.number().integer().min(1).default(5),

  // ── Seguridad del provisioning ────────────────────────────────────────────
  // Secret para firmar claim tokens (HMAC-SHA256). Opcional en desarrollo.
  // Producción: obligatorio, mínimo 32 caracteres.
  CLAIM_SECRET: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(32).required(),
    otherwise: Joi.string().min(16).optional().allow(''),
  }),
  // Exigir claim token firmado cuando CLAIM_SECRET está activo.
  // Producción: default true (fail-closed). Desarrollo: default false.
  CLAIM_STRICT: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.boolean().truthy('true').falsy('false').default(true),
    otherwise: Joi.boolean().truthy('true').falsy('false').default(false),
  }),

  // ── OTA firmware storage ──────────────────────────────────────────────────
  // Directorio donde se almacenan los binarios de firmware subidos.
  // Ruta absoluta recomendada en producción. Default dev: ./ota-uploads (relativo a cwd).
  OTA_STORAGE_PATH: Joi.string().optional(),
  // URL base del backend (usada para construir la URL de descarga del OTA trigger).
  // Ej: https://api.tudominio.com
  OTA_BASE_URL: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().uri().required(),
    otherwise: Joi.string().uri().default('http://localhost:3001'),
  }),
  // Tiempo de expiración del token de descarga OTA (minutos). T012: default 15;
  // MUST ≤ OTA_MANIFEST_WINDOW_MINUTES (cap runtime en computeOtaDownloadDeadlines).
  OTA_TOKEN_EXPIRY_MINUTES: Joi.number().integer().min(5).default(15),
  // Ventana de confirmación remota tras PENDING_CONFIRMATION (ADR-B1 §7 / T025).
  // Default 15 min. timed_out ≠ rollback garantizado.
  OTA_REMOTE_CONFIRM_TIMEOUT_MINUTES: Joi.number().integer().min(1).default(15),
  // Intervalo del watchdog que marca timed_out (mín. 10 s; default 60 s).
  OTA_CONFIRM_WATCHDOG_INTERVAL_MS: Joi.number().integer().min(10_000).default(60_000),
  // Manifest firmado (023 T032 / T012): ventana issuedAt→expiresAt = 15 min.
  OTA_MANIFEST_WINDOW_MINUTES: Joi.number().integer().min(1).default(15),
  OTA_MANIFEST_KEY_ID: Joi.string().default('root-test-1'),
  OTA_MANIFEST_CHANNEL: Joi.string().default('stable'),
  // PKCS8 PEM ECDSA P-256 en variable (alternativa a FILE; mutuamente exclusivo).
  OTA_MANIFEST_PRIVATE_KEY_PEM: Joi.string().optional(),
  // Ruta local a PKCS8 PEM (preferido lab). Mutuamente exclusivo con *_PEM.
  OTA_MANIFEST_PRIVATE_KEY_FILE: Joi.string().optional(),
  // Hosts permitidos en URL de descarga OTA (CSV). Fail-closed si vacío en deploy.
  OTA_DOWNLOAD_HOST_ALLOWLIST: Joi.string().default('localhost,127.0.0.1'),
  // T052 — fan-out canary. Default false: sin dispatch hasta lab + invoke.
  OTA_ROLLOUT_DISPATCH_ENABLED: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(false),
  // Clave at-rest dedicada (hex 64 / base64 32 bytes).
  // Obligatoria en production: rotar JWT no debe invalidar triggers sellados.
  // En development/test: opcional → fallback HKDF(JWT_SECRET) solo lab local.
  SECRETS_AT_REST_KEY: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(32).required(),
    otherwise: Joi.string().min(32).optional(),
  }),

  // ── CORS ──────────────────────────────────────────────────────────────────
  // URL base del frontend. En producción es obligatoria y restringe CORS.
  // En desarrollo se añade automáticamente localhost.
  FRONTEND_URL: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().uri().required(),
    otherwise: Joi.string().uri().default('http://localhost:3000'),
  }),
});
