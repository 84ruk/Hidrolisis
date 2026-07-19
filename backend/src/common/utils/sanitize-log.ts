/**
 * Utilidad para redactar campos sensibles antes de escribirlos en logs o consola.
 *
 * IMPORTANTE: Esta función es solo para output de observabilidad (Logger, stdout).
 * Los registros de auditoría en base de datos pueden almacenar información más
 * completa según la política de retención del sistema.
 *
 * Uso:
 *   this.logger.log(sanitizeForLog({ action, deviceId, password }));
 *   // → { action: '...', deviceId: '...', password: '[REDACTED]' }
 */

// Las claves están en minúsculas para que la comparación key.toLowerCase() sea correcta.
const SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  'password',
  'secret',
  'token',
  'code',
  'hash',
  'provisioningcodehash',
  'claimsecret',
  'mqttpassword',
  'newpassword',
  'currentpassword',
  'accesstoken',
  'refreshtoken',
  'resettoken',
  'hmac',
  'apisecret',
  'apikey',
  'mailpass',
  'triggerpayloadsealed',
  'trigger_payload_sealed',
  'plaintext',
  'ciphertext',
  'sealed',
  'unseal',
]);

const REDACTED = '[REDACTED]';

/**
 * Retorna una copia superficial del objeto con los campos sensibles redactados.
 * No modifica el objeto original. No aplica redacción recursiva (un nivel).
 */
export function sanitizeForLog(
  obj: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    result[key] = SENSITIVE_KEYS.has(key.toLowerCase()) ? REDACTED : value;
  }
  return result;
}

/**
 * Redacta campos sensibles en objetos anidados (hasta 2 niveles de profundidad).
 * Usar cuando los metadatos de auditoría pueden contener sub-objetos.
 */
export function sanitizeForLogDeep(
  obj: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      result[key] = REDACTED;
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      result[key] = sanitizeForLog(value as Record<string, unknown>);
    } else {
      result[key] = value;
    }
  }
  return result;
}
