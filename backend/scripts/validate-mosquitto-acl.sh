#!/usr/bin/env bash
# validate-mosquitto-acl.sh — Smoke test estático del ACL Mosquitto (F2-020 / F4).
#
# Verifica que mosquitto/acl.conf incluya los topics mínimos del contrato MQTT
# lifecycle F4, sin topics legacy F4-B ni wildcards amplios (p. ej. ota/#).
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
  "topic read reactor/+/credentials/saved"
  "topic read reactor/+/credentials/connected"
  "topic read reactor/+/credentials/finalized"
  "topic read reactor/+/ota/status"
  "topic write reactor/+/credentials/prepare"
  "topic write reactor/+/credentials/commit"
  "topic write reactor/+/credentials/finalize"
  "topic write reactor/+/credentials/abort"
  "topic write reactor/+/ota/trigger"
  "pattern read reactor/%u/credentials/prepare"
  "pattern write reactor/%u/credentials/saved"
  "pattern write reactor/%u/ota/status"
  "topic read reactor/+/telemetry"
  "topic read reactor/+/alarm"
  "topic write reactor/+/command"
  "topic write reactor/+/config"
  "pattern write reactor/%u/heartbeat"
  "pattern write reactor/%u/config/ack"
)

fail=0

for line in "${REQUIRED[@]}"; do
  if ! grep -qF "${line}" "${ACL}"; then
    echo "MISSING: ${line}"
    fail=1
  fi
done

# Legacy F4-B must be absent
if grep -qxF 'topic write reactor/+/credentials' "${ACL}"; then
  echo "FORBIDDEN legacy: topic write reactor/+/credentials"
  fail=1
fi
if grep -qxF 'pattern read reactor/%u/credentials' "${ACL}"; then
  echo "FORBIDDEN legacy: pattern read reactor/%u/credentials"
  fail=1
fi
if grep -qF 'credentials/ack' "${ACL}"; then
  echo "FORBIDDEN legacy: credentials/ack"
  fail=1
fi
if grep -qF 'ota/#' "${ACL}"; then
  echo "FORBIDDEN wildcard present: ota/#"
  fail=1
fi

if [[ "${fail}" -ne 0 ]]; then
  echo ""
  echo "ACL validation FAILED — ver mosquitto/acl.conf y scripts/setup-mqtt-auth.sh"
  exit 1
fi

echo "ACL validation OK: ${ACL}"
exit 0
