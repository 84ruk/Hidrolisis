#!/usr/bin/env bash
# validate-mosquitto-acl.sh — Smoke test estático del ACL Mosquitto (F2-020).
#
# Verifica que mosquitto/acl.conf incluya los topics mínimos del contrato MQTT
# sin wildcards amplios innecesarios (p. ej. ota/#).
#
# Uso (desde raíz del repo):
#   ./backend/scripts/validate-mosquitto-acl.sh
#
# Exit 0 = OK, exit 1 = faltan reglas o hay wildcards prohibidos.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ACL="${ROOT}/mosquitto/acl.conf"

if [[ ! -f "${ACL}" ]]; then
  echo "ERROR: no existe ${ACL}"
  exit 1
fi

REQUIRED=(
  "topic read reactor/+/credentials/ack"
  "topic read reactor/+/ota/status"
  "topic write reactor/+/credentials"
  "topic write reactor/+/ota/trigger"
  "pattern read reactor/%u/credentials"
  "pattern write reactor/%u/credentials/ack"
  "pattern write reactor/%u/ota/status"
  "topic read reactor/+/telemetry"
  "topic read reactor/+/alarm"
  "topic write reactor/+/command"
  "topic write reactor/+/config"
  "pattern write reactor/%u/heartbeat"
  "pattern write reactor/%u/config/ack"
)

FORBIDDEN=(
  "ota/#"
)

fail=0

for line in "${REQUIRED[@]}"; do
  if ! grep -qF "${line}" "${ACL}"; then
    echo "MISSING: ${line}"
    fail=1
  fi
done

for pattern in "${FORBIDDEN[@]}"; do
  if grep -qF "${pattern}" "${ACL}"; then
    echo "FORBIDDEN wildcard present: ${pattern}"
    fail=1
  fi
done

if [[ "${fail}" -ne 0 ]]; then
  echo ""
  echo "ACL validation FAILED — ver mosquitto/acl.conf y scripts/setup-mqtt-auth.sh"
  exit 1
fi

echo "ACL validation OK: ${ACL}"
exit 0
