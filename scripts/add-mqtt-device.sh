#!/usr/bin/env bash
# add-mqtt-device.sh — Agrega o rota credenciales MQTT de un dispositivo.
#
# Uso:
#   ./scripts/add-mqtt-device.sh <deviceId> <deviceSecret>
#
# Ejemplo:
#   ./scripts/add-mqtt-device.sh reactor-001 "<secret>"

set -euo pipefail

DEVICE_ID="${1:-${DEVICE_ID:-}}"
DEVICE_SECRET="${2:-${DEVICE_SECRET:-}}"
CONTAINER="hacka-mqtt"

if [[ -z "${DEVICE_ID}" || -z "${DEVICE_SECRET}" ]]; then
  echo "Uso: $0 <deviceId> <deviceSecret>"
  echo "O define DEVICE_ID y DEVICE_SECRET en el entorno."
  exit 1
fi

if ! docker ps --format '{{.Names}}' | grep -q "^${CONTAINER}$"; then
  echo "ERROR: El contenedor '${CONTAINER}' no está corriendo."
  echo "Ejecuta primero: docker compose up -d mqtt"
  exit 1
fi

echo "Agregando/rotando credenciales para device: ${DEVICE_ID}"
docker exec -i "${CONTAINER}" mosquitto_passwd -b /mosquitto/config/passwd \
  "${DEVICE_ID}" "${DEVICE_SECRET}"

echo "✓ Credenciales actualizadas."
echo "Reinicia el broker si es necesario: docker compose restart mqtt"
