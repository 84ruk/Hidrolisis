#!/usr/bin/env bash
# Fingerprint SHA-256 de claves OTA lab (023-B2a).
# Nunca imprime material privado — solo digest del SPKI DER.
#
# Uso:
#   scripts/ota-lab-key-fingerprint.sh --private /ruta/gitignored/manifest-pkcs8.pem
#   scripts/ota-lab-key-fingerprint.sh --public  /ruta/manifest-pub.pem
#   scripts/ota-lab-key-fingerprint.sh --private a.pem --public b.pem   # compara
#
set -euo pipefail

PRIVATE=""
PUBLIC=""

usage() {
  sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --private) PRIVATE="${2:-}"; shift 2 ;;
    --public)  PUBLIC="${2:-}"; shift 2 ;;
    -h|--help) usage ;;
    *) echo "arg desconocido: $1" >&2; usage ;;
  esac
done

if [[ -z "$PRIVATE" && -z "$PUBLIC" ]]; then
  usage
fi

fp_from_private() {
  local path="$1"
  # Deriva pública y hashea SPKI DER — no vuelca la privada a stdout.
  openssl pkey -in "$path" -pubout 2>/dev/null \
    | openssl pkey -pubin -outform DER 2>/dev/null \
    | openssl dgst -sha256 -hex \
    | awk '{print $NF}'
}

fp_from_public() {
  local path="$1"
  openssl pkey -pubin -in "$path" -outform DER 2>/dev/null \
    | openssl dgst -sha256 -hex \
    | awk '{print $NF}'
}

FP_PRIV=""
FP_PUB=""

if [[ -n "$PRIVATE" ]]; then
  if [[ ! -f "$PRIVATE" ]]; then
    echo "error: no existe --private $PRIVATE" >&2
    exit 2
  fi
  FP_PRIV="$(fp_from_private "$PRIVATE")"
  echo "private→pub SPKI sha256: $FP_PRIV"
fi

if [[ -n "$PUBLIC" ]]; then
  if [[ ! -f "$PUBLIC" ]]; then
    echo "error: no existe --public $PUBLIC" >&2
    exit 2
  fi
  FP_PUB="$(fp_from_public "$PUBLIC")"
  echo "public SPKI sha256:      $FP_PUB"
fi

if [[ -n "$FP_PRIV" && -n "$FP_PUB" ]]; then
  if [[ "$FP_PRIV" == "$FP_PUB" ]]; then
    echo "align: OK (mismo fingerprint)"
    exit 0
  fi
  echo "align: FAIL (fingerprints distintos)" >&2
  exit 3
fi
