#!/usr/bin/env bash
# generate-keys.sh — Genera las claves de seguridad para un lote de producción
#
# Uso:
#   ./scripts/generate-keys.sh --output-dir keys/prod-2026-batch-1
#
# Genera:
#   keys/*/secure_boot_signing_key.pem  — Clave RSA-3072 para Secure Boot v2
#   keys/*/flash_enc_key.bin            — Clave AES-256 para Flash Encryption (Método B)
#
# SEGURIDAD:
#   - Ejecutar SOLO en un sistema seguro (air-gapped o HSM).
#   - Las claves generadas deben almacenarse en un sistema de gestión de secretos.
#   - NUNCA commitear estas claves al repositorio.
#   - El directorio keys/ está en .gitignore.

set -euo pipefail

OUTPUT_DIR=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --output-dir) OUTPUT_DIR="$2"; shift 2 ;;
    *) echo "Argumento desconocido: $1"; exit 1 ;;
  esac
done

[[ -z "$OUTPUT_DIR" ]] && { echo "ERROR: --output-dir requerido"; exit 1; }

if [[ -d "$OUTPUT_DIR" ]]; then
  echo "ERROR: El directorio ya existe: $OUTPUT_DIR"
  echo "       Por seguridad, no sobreescribir claves existentes."
  exit 1
fi

mkdir -p "$OUTPUT_DIR"

echo "Generando claves de seguridad para producción..."
echo "  Directorio: $OUTPUT_DIR"
echo ""

# Secure Boot v2 — RSA-3072
echo "[1/2] Generando clave Secure Boot v2 (RSA-3072)..."
espsecure.py generate_signing_key \
  --version 2 \
  --scheme rsa3072 \
  "$OUTPUT_DIR/secure_boot_signing_key.pem"
chmod 600 "$OUTPUT_DIR/secure_boot_signing_key.pem"
echo "      Generada: $OUTPUT_DIR/secure_boot_signing_key.pem"

# Flash Encryption — AES-256
echo ""
echo "[2/2] Generando clave Flash Encryption (AES-256)..."
espsecure.py generate_flash_encryption_key \
  "$OUTPUT_DIR/flash_enc_key.bin"
chmod 600 "$OUTPUT_DIR/flash_enc_key.bin"
echo "      Generada: $OUTPUT_DIR/flash_enc_key.bin"

# Checksums para verificar integridad de las copias
echo ""
echo "Checksums:"
sha256sum "$OUTPUT_DIR/secure_boot_signing_key.pem"
sha256sum "$OUTPUT_DIR/flash_enc_key.bin"

echo ""
echo "═══════════════════════════════════════════════════════════════════════"
echo " IMPORTANTE: Proteger estas claves inmediatamente."
echo ""
echo " 1. Mover a un sistema de gestión de secretos (HSM / Vault)."
echo " 2. Crear backup cifrado off-site."
echo " 3. Registrar los checksums en un registro de auditoría."
echo " 4. Confirmar que $OUTPUT_DIR NO está en el repositorio git."
echo "═══════════════════════════════════════════════════════════════════════"
