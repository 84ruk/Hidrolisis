#!/usr/bin/env bash
# remove-mqtt-device.sh — Elimina credenciales MQTT de un dispositivo en Mosquitto.
#
# Uso:
#   ./scripts/remove-mqtt-device.sh <deviceId>
#

set -euo pipefail

DEVICE_ID="${1:-${DEVICE_ID:-}}"
CONTAINER="hacka-mqtt"

if [[ -z "${DEVICE_ID}" ]]; then
  echo "Uso: $0 <deviceId>"
  echo "O define DEVICE_ID en el entorno."
  exit 1
fi

if ! docker ps --format '{{.Names}}' | grep -q "^${CONTAINER}$"; then
  echo "ERROR: El contenedor '${CONTAINER}' no está corriendo."
  echo "Ejecuta primero: docker compose up -d mqtt"
  exit 1
fi

echo "Eliminando credenciales para device: ${DEVICE_ID}"
docker exec -i "${CONTAINER}" mosquitto_passwd -D /mosquitto/config/passwd "${DEVICE_ID}"

echo "✓ Credenciales eliminadas."
echo "Reinicia el broker si es necesario: docker compose restart mqtt"
