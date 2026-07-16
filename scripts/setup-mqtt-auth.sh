#!/usr/bin/env bash
# setup-mqtt-auth.sh — Genera el archivo de credenciales MQTT para Mosquitto.
#
# Uso: ./scripts/setup-mqtt-auth.sh
#
# Ejecutar UNA VEZ antes de levantar el broker o cuando se agregue un dispositivo nuevo.
# Las credenciales generadas van al archivo mosquitto/passwd (no committear en git).

set -euo pipefail

PASSWD_FILE="$(dirname "$0")/../mosquitto/passwd"
ACL_FILE="$(dirname "$0")/../mosquitto/acl.conf"
CONTAINER="hacka-mqtt"

echo "=== Configurando autenticación MQTT ==="

# Verificar que el contenedor del broker está corriendo
if ! docker ps --format '{{.Names}}' | grep -q "^${CONTAINER}$"; then
  echo "ERROR: El contenedor '${CONTAINER}' no está corriendo."
  echo "Ejecuta primero: docker compose up -d mqtt"
  exit 1
fi

# Leer las credenciales del .env si existen, sino usar defaults de desarrollo
BACKEND_USER="${MQTT_USERNAME:-backend}"
BACKEND_PASS="${MQTT_PASSWORD:-}"

if [[ -z "$BACKEND_PASS" ]]; then
  echo ""
  echo "Ingresa la contraseña para el usuario MQTT del backend ('${BACKEND_USER}'):"
  read -rs BACKEND_PASS
  echo ""
fi

# Crear (o recrear) el archivo con el usuario del backend
echo "Creando usuario backend: ${BACKEND_USER}"
docker exec -i "${CONTAINER}" mosquitto_passwd -c -b /mosquitto/config/passwd \
  "${BACKEND_USER}" "${BACKEND_PASS}"

# Generar ACL local con el usuario backend
cat > "${ACL_FILE}" <<EOF
# Mosquitto ACL (generado por setup-mqtt-auth.sh)
# Backend (servicio NestJS) — consume telemetria y publica comandos/config.
user ${BACKEND_USER}
topic read reactor/+/telemetry
topic read reactor/+/alarm
topic read reactor/+/event
topic read reactor/+/heartbeat
topic read reactor/+/config/ack
topic read reactor/+/credentials/saved
topic read reactor/+/credentials/connected
topic read reactor/+/credentials/finalized
topic read reactor/+/ota/status
topic write reactor/+/command
topic write reactor/+/config
topic write reactor/+/credentials/prepare
topic write reactor/+/credentials/commit
topic write reactor/+/credentials/finalize
topic write reactor/+/credentials/abort
topic write reactor/+/ota/trigger

# Dispositivos — acceso limitado a sus propios topics por username (%u = deviceId)
pattern read reactor/%u/command
pattern read reactor/%u/config
pattern read reactor/%u/credentials/prepare
pattern read reactor/%u/credentials/commit
pattern read reactor/%u/credentials/finalize
pattern read reactor/%u/credentials/abort
pattern read reactor/%u/ota/trigger
pattern write reactor/%u/telemetry
pattern write reactor/%u/alarm
pattern write reactor/%u/event
pattern write reactor/%u/heartbeat
pattern write reactor/%u/config/ack
pattern write reactor/%u/credentials/saved
pattern write reactor/%u/credentials/connected
pattern write reactor/%u/credentials/finalized
pattern write reactor/%u/ota/status
EOF

# Agregar dispositivos adicionales
add_device() {
  local DEVICE_ID="$1"
  local DEVICE_PASS="$2"
  echo "Agregando dispositivo: ${DEVICE_ID}"
  docker exec -i "${CONTAINER}" mosquitto_passwd -b /mosquitto/config/passwd \
    "${DEVICE_ID}" "${DEVICE_PASS}"
}

echo ""
echo "Ingresa la contraseña para el dispositivo 'reactor-001':"
read -rs DEVICE_PASS
echo ""
add_device "reactor-001" "${DEVICE_PASS}"

# Copiar el archivo passwd generado del contenedor al host (para persistencia)
docker cp "${CONTAINER}:/mosquitto/config/passwd" "${PASSWD_FILE}"

echo ""
echo "✓ Archivo de credenciales generado en: mosquitto/passwd"
echo "✓ ACL generado en: mosquitto/acl.conf"
echo ""
echo "Actualiza tu backend/.env con:"
echo "  MQTT_USERNAME=${BACKEND_USER}"
echo "  MQTT_PASSWORD=<la_contraseña_del_backend>"
echo ""
echo "Actualiza tu firmware/src/config.h con:"
echo "  #define MQTT_USERNAME  \"reactor-001\""
echo "  #define MQTT_PASSWORD  \"<la_contraseña_del_dispositivo>\""
echo ""
echo "Reinicia el broker para aplicar los cambios:"
echo "  docker compose restart mqtt"
