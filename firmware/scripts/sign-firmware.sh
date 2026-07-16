#!/usr/bin/env bash
# sign-firmware.sh — Firma el firmware de producción para Secure Boot v2
#
# Uso:
#   ./scripts/sign-firmware.sh --keyfile keys/secure_boot_signing_key.pem
#   ./scripts/sign-firmware.sh --keyfile keys/secure_boot_signing_key.pem --build-dir .pio/build/prod
#
# Prerrequisitos:
#   pip install espsecure
#   pio run -e prod  (genera .pio/build/prod/firmware.bin)
#
# Genera:
#   .pio/build/prod/firmware_signed.bin  — listo para flashear con factory-flash.sh --secure-boot

set -euo pipefail

KEYFILE=""
BUILD_DIR=".pio/build/prod"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --keyfile)   KEYFILE="$2";    shift 2 ;;
    --build-dir) BUILD_DIR="$2";  shift 2 ;;
    *) echo "Argumento desconocido: $1"; exit 1 ;;
  esac
done

[[ -z "$KEYFILE"   ]] && { echo "ERROR: --keyfile requerido"; exit 1; }
[[ ! -f "$KEYFILE" ]] && { echo "ERROR: Clave no encontrada: $KEYFILE"; exit 1; }

INPUT="$BUILD_DIR/firmware.bin"
OUTPUT="$BUILD_DIR/firmware_signed.bin"

[[ ! -f "$INPUT" ]] && { echo "ERROR: $INPUT no encontrado. Ejecutar: pio run -e prod"; exit 1; }

echo "Firmando firmware para Secure Boot v2..."
echo "  Input:  $INPUT"
echo "  Output: $OUTPUT"
echo "  Clave:  $KEYFILE"

espsecure.py sign_data \
  --version 2 \
  --keyfile "$KEYFILE" \
  --output "$OUTPUT" \
  "$INPUT"

SHA256=$(sha256sum "$OUTPUT" | cut -d' ' -f1)
SIZE=$(wc -c < "$OUTPUT")

echo ""
echo "Firmware firmado:"
echo "  Archivo: $OUTPUT"
echo "  Tamaño:  $SIZE bytes"
echo "  SHA256:  $SHA256"
echo ""
echo "Listo para factory-flash.sh --secure-boot"
