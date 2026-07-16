#!/usr/bin/env bash
# factory-flash.sh — Flasheo de fábrica para ESP32 de producción
#
# Uso:
#   ./scripts/factory-flash.sh --port /dev/ttyUSB0 --device reactor-001
#   ./scripts/factory-flash.sh --port /dev/ttyUSB0 --device reactor-001 --secure-boot
#   ./scripts/factory-flash.sh --port /dev/ttyUSB0 --device reactor-001 --secure-boot --flash-encrypt-key keys/flash_enc_key.bin
#
# Prerrequisitos:
#   pip install esptool espsecure espefuse
#   pio run -e prod  (genera los binarios en .pio/build/prod/)
#
# Con --secure-boot, el firmware debe estar firmado previamente con sign-firmware.sh
# Con --flash-encrypt-key, usa cifrado externo (Método B). Sin él, el ESP32 genera
# la clave en el primer boot (Método A — sin recovery por UART tras primer boot).

set -euo pipefail

# ─── Defaults ──────────────────────────────────────────────────────────────────
PORT=""
DEVICE_ID=""
BAUD=921600
ENABLE_SECURE_BOOT=false
FLASH_ENC_KEY=""
BUILD_DIR=".pio/build/prod"
ARDUINO_TOOLS="$HOME/.platformio/packages/framework-arduinoespressif32/tools/partitions"

# ─── Parse args ────────────────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
  case "$1" in
    --port)            PORT="$2";             shift 2 ;;
    --device)          DEVICE_ID="$2";        shift 2 ;;
    --baud)            BAUD="$2";             shift 2 ;;
    --secure-boot)     ENABLE_SECURE_BOOT=true; shift ;;
    --flash-encrypt-key) FLASH_ENC_KEY="$2"; shift 2 ;;
    *) echo "Argumento desconocido: $1"; exit 1 ;;
  esac
done

# ─── Validaciones ──────────────────────────────────────────────────────────────
[[ -z "$PORT"      ]] && { echo "ERROR: --port requerido (ej: /dev/ttyUSB0)"; exit 1; }
[[ -z "$DEVICE_ID" ]] && { echo "ERROR: --device requerido (ej: reactor-001)"; exit 1; }

FIRMWARE="$BUILD_DIR/firmware.bin"
if [[ "$ENABLE_SECURE_BOOT" == "true" ]]; then
  FIRMWARE="$BUILD_DIR/firmware_signed.bin"
fi

[[ ! -f "$BUILD_DIR/bootloader.bin"  ]] && { echo "ERROR: $BUILD_DIR/bootloader.bin no encontrado. Ejecutar: pio run -e prod"; exit 1; }
[[ ! -f "$BUILD_DIR/partitions.bin"  ]] && { echo "ERROR: $BUILD_DIR/partitions.bin no encontrado"; exit 1; }
[[ ! -f "$FIRMWARE"                  ]] && { echo "ERROR: $FIRMWARE no encontrado. Ejecutar: pio run -e prod (+ sign-firmware.sh si --secure-boot)"; exit 1; }

if [[ -n "$FLASH_ENC_KEY" ]] && [[ ! -f "$FLASH_ENC_KEY" ]]; then
  echo "ERROR: Clave de Flash Encryption no encontrada: $FLASH_ENC_KEY"
  exit 1
fi

# ─── Log ───────────────────────────────────────────────────────────────────────
echo "═══════════════════════════════════════════════════════"
echo " Factory Flash — Reactor de Hidrólisis"
echo "═══════════════════════════════════════════════════════"
echo " Puerto:         $PORT"
echo " Device ID:      $DEVICE_ID"
echo " Firmware:       $FIRMWARE"
echo " Secure Boot:    $ENABLE_SECURE_BOOT"
echo " Flash Enc Key:  ${FLASH_ENC_KEY:-'(generación automática en primer boot)'}"
echo "═══════════════════════════════════════════════════════"
echo ""
echo "ADVERTENCIA: Operación destructiva. El contenido actual de la flash se borrará."
read -r -p "Continuar? [y/N] " confirm
[[ "$confirm" =~ ^[yY]$ ]] || { echo "Cancelado."; exit 0; }

# ─── Paso 1: Borrar flash ───────────────────────────────────────────────────────
echo ""
echo "[1/4] Borrando flash..."
esptool.py --chip esp32 --port "$PORT" --baud "$BAUD" erase_flash
echo "      Flash borrada."

# ─── Paso 2: Flashear binarios ─────────────────────────────────────────────────
echo ""
echo "[2/4] Flasheando binarios..."

BOOT_APP0="$ARDUINO_TOOLS/boot_app0.bin"
[[ ! -f "$BOOT_APP0" ]] && BOOT_APP0="$BUILD_DIR/boot_app0.bin"

if [[ -n "$FLASH_ENC_KEY" ]]; then
  echo "      Cifrando firmware con clave externa..."
  espsecure.py encrypt_flash_data \
    --keyfile "$FLASH_ENC_KEY" \
    --address 0x10000 \
    --output "$BUILD_DIR/firmware_enc.bin" \
    "$FIRMWARE"
  FIRMWARE_TO_FLASH="$BUILD_DIR/firmware_enc.bin"

  espsecure.py encrypt_flash_data \
    --keyfile "$FLASH_ENC_KEY" \
    --address 0x1000 \
    --output "$BUILD_DIR/bootloader_enc.bin" \
    "$BUILD_DIR/bootloader.bin"
  BOOTLOADER_TO_FLASH="$BUILD_DIR/bootloader_enc.bin"
else
  FIRMWARE_TO_FLASH="$FIRMWARE"
  BOOTLOADER_TO_FLASH="$BUILD_DIR/bootloader.bin"
fi

esptool.py --chip esp32 --port "$PORT" --baud "$BAUD" \
  write_flash \
  0x1000  "$BOOTLOADER_TO_FLASH" \
  0x8000  "$BUILD_DIR/partitions.bin" \
  0xe000  "$BOOT_APP0" \
  0x10000 "$FIRMWARE_TO_FLASH"
echo "      Binarios flasheados."

# ─── Paso 3: Quemar clave de Flash Encryption (Método B) ──────────────────────
if [[ -n "$FLASH_ENC_KEY" ]]; then
  echo ""
  echo "[3/4] Quemando clave de Flash Encryption en eFuse BLOCK_KEY0..."
  echo "      ADVERTENCIA IRREVERSIBLE: eFuse no puede deshacerse."
  read -r -p "      Confirmar quema de eFuse de Flash Encryption? [y/N] " confirm_efuse
  if [[ "$confirm_efuse" =~ ^[yY]$ ]]; then
    espefuse.py --chip esp32 --port "$PORT" \
      burn_key BLOCK_KEY0 "$FLASH_ENC_KEY" FLASH_ENCRYPTION
    echo "      eFuse Flash Encryption quemado."
  else
    echo "      OMITIDO: eFuse Flash Encryption no quemado. El firmware está cifrado pero el ESP32 no puede descifrarlo."
    echo "      Re-flashear con firmware sin cifrar o quemar el eFuse."
    exit 1
  fi
else
  echo ""
  echo "[3/4] Flash Encryption: generación automática en primer boot (Método A)."
  echo "      La clave será generada internamente y quemada en eFuse en el primer arranque."
  echo "      NOTA: Sin clave externa, no hay recovery por UART si el dispositivo falla."
fi

# ─── Paso 4: Quemar eFuse de Secure Boot (opcional) ───────────────────────────
if [[ "$ENABLE_SECURE_BOOT" == "true" ]]; then
  echo ""
  echo "[4/4] Habilitando Secure Boot v2..."
  echo "      ADVERTENCIA IRREVERSIBLE: ABS_DONE_0 no puede deshacerse."
  echo "      El firmware DEBE estar correctamente firmado antes de proceder."
  read -r -p "      Confirmar quema de eFuse Secure Boot? [y/N] " confirm_sb
  if [[ "$confirm_sb" =~ ^[yY]$ ]]; then
    espefuse.py --chip esp32 --port "$PORT" \
      burn_efuse ABS_DONE_0
    echo "      eFuse Secure Boot quemado. Solo firmware firmado puede ejecutarse."
  else
    echo "      OMITIDO: Secure Boot no habilitado."
  fi
else
  echo ""
  echo "[4/4] Secure Boot: omitido (no se pasó --secure-boot)."
fi

# ─── Resumen ───────────────────────────────────────────────────────────────────
echo ""
echo "═══════════════════════════════════════════════════════"
echo " Factory flash completado para device: $DEVICE_ID"
echo "═══════════════════════════════════════════════════════"
echo ""
echo "Verificar estado de seguridad:"
echo "  esptool.py --chip esp32 --port $PORT get_security_info"
echo "  espefuse.py --chip esp32 --port $PORT summary"
echo ""
echo "Próximo paso: El dispositivo iniciará en modo SoftAP."
echo "Conectar al SSID 'reactor-setup-XXYY' para completar provisioning."
