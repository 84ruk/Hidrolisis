#!/usr/bin/env bash
# lab-ota-rollback.sh — Operaciones de laboratorio 023-B1c (ESP32-S3).
#
# Nunca asume flash 4 MB: usa flash_id y pide confirmación humana antes de
# cualquier acceso a puerto o escritura. No usa MQTT ni Update.*.
#
# Uso:
#   ./scripts/lab-ota-rollback.sh flash-id --port /dev/cu.usbmodemXXXX
#   ./scripts/lab-ota-rollback.sh backup   --port /dev/cu.usbmodemXXXX --out ./lab_backup.bin
#   ./scripts/lab-ota-rollback.sh restore  --port /dev/cu.usbmodemXXXX --in  ./lab_backup.bin
#   ./scripts/lab-ota-rollback.sh print-protocol
#
# Variables opcionales:
#   ESPTOOL   ruta a esptool.py (default: PlatformIO tool-esptoolpy o PATH)
#   OTATOOL   ruta a otatool.py de ESP-IDF (hipótesis; no garantiza de NEW)
#   CHIP      default esp32s3

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CHIP="${CHIP:-esp32s3}"
BAUD="${BAUD:-460800}"
PORT=""
OUT=""
IN_FILE=""
CMD="${1:-}"

shift || true

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --out)  OUT="$2"; shift 2 ;;
    --in)   IN_FILE="$2"; shift 2 ;;
    --baud) BAUD="$2"; shift 2 ;;
    -h|--help)
      sed -n '1,25p' "$0"
      exit 0
      ;;
    *)
      echo "Argumento desconocido: $1" >&2
      exit 1
      ;;
  esac
done

confirm() {
  local prompt="$1"
  local answer=""
  echo ""
  echo "═══════════════════════════════════════════════════════"
  echo " CONFIRMACIÓN HUMANA REQUERIDA"
  echo "═══════════════════════════════════════════════════════"
  echo "$prompt"
  read -r -p "Escriba exactamente 'yes' para continuar: " answer
  [[ "$answer" == "yes" ]] || { echo "Cancelado."; exit 0; }
}

resolve_esptool() {
  if [[ -n "${ESPTOOL:-}" && -x "$ESPTOOL" ]]; then
    echo "$ESPTOOL"
    return
  fi
  local pio_tool="$HOME/.platformio/packages/tool-esptoolpy/esptool.py"
  if [[ -f "$pio_tool" ]]; then
    echo "python3 $pio_tool"
    return
  fi
  if command -v esptool.py >/dev/null 2>&1; then
    echo "esptool.py"
    return
  fi
  echo "ERROR: esptool no encontrado. Defina ESPTOOL=..." >&2
  exit 1
}

ESPTOOL_CMD="$(resolve_esptool)"

require_port() {
  [[ -n "$PORT" ]] || { echo "ERROR: --port requerido"; exit 1; }
}

print_protocol() {
  local doc="$ROOT/../specs/023-robust-ota/LAB_ROLLBACK_B1c.md"
  if [[ -f "$doc" ]]; then
    echo "Protocolo: $doc"
    echo "Resultados: PASS_ROLLBACK | INCONCLUSIVE_TOOLCHAIN | FAIL_ROLLBACK | ABORT_RECOVERED"
    echo "Calificación A obligatoria antes de B. flash_id antes de backup."
    echo "otatool switch = hipótesis; verificar state= por serial."
  else
    echo "Ver specs/023-robust-ota/LAB_ROLLBACK_B1c.md"
  fi
}

cmd_flash_id() {
  require_port
  confirm "Ejecutar flash_id en chip=$CHIP port=$PORT (solo lectura de ID/tamaño)."
  # shellcheck disable=SC2086
  $ESPTOOL_CMD --chip "$CHIP" --port "$PORT" flash_id
  echo ""
  echo "Anote 'Detected flash size'. El backup debe usar exactamente ese tamaño."
  echo "NO use 0x400000 salvo que el DUT confirme 4 MB."
}

parse_flash_size_bytes_from_flash_id() {
  # Lee de stdin la salida de flash_id; imprime bytes o vacío.
  local line size_mb
  while IFS= read -r line; do
    if [[ "$line" =~ Detected\ flash\ size:\ ([0-9]+)MB ]]; then
      size_mb="${BASH_REMATCH[1]}"
      echo $((size_mb * 1024 * 1024))
      return 0
    fi
  done
  return 1
}

cmd_backup() {
  require_port
  [[ -n "$OUT" ]] || { echo "ERROR: --out requerido"; exit 1; }
  confirm "Lectura completa de flash port=$PORT → $OUT (solo lectura; puerto ocupado)."

  local tmp_id
  tmp_id="$(mktemp)"
  # shellcheck disable=SC2086
  $ESPTOOL_CMD --chip "$CHIP" --port "$PORT" flash_id 2>&1 | tee "$tmp_id"
  local nbytes=""
  nbytes="$(parse_flash_size_bytes_from_flash_id < "$tmp_id" || true)"
  rm -f "$tmp_id"

  if [[ -z "$nbytes" ]]; then
    echo "ERROR: no se pudo parsear el tamaño desde flash_id. Abortando (no se asume 4 MB)." >&2
    exit 1
  fi

  echo "Tamaño detectado: $nbytes bytes (0x$(printf '%x' "$nbytes"))"
  confirm "Confirmar backup read_flash 0x0 size=$nbytes → $OUT"

  # shellcheck disable=SC2086
  $ESPTOOL_CMD --chip "$CHIP" --port "$PORT" --baud "$BAUD" read_flash 0x0 "$nbytes" "$OUT"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$OUT"
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$OUT"
  fi
  echo "Backup OK. Guarde el hash en la bitácora."
}

cmd_restore() {
  require_port
  [[ -n "$IN_FILE" && -f "$IN_FILE" ]] || { echo "ERROR: --in archivo existente requerido"; exit 1; }
  local sz
  sz="$(wc -c < "$IN_FILE" | tr -d ' ')"
  confirm "DESTRUCTIVO: write_flash 0x0 ← $IN_FILE ($sz bytes) en port=$PORT chip=$CHIP"
  # shellcheck disable=SC2086
  $ESPTOOL_CMD --chip "$CHIP" --port "$PORT" --baud "$BAUD" write_flash 0x0 "$IN_FILE"
  echo "Restore enviado. Clasificación típica si abortó la prueba: ABORT_RECOVERED"
}

cmd_hint_otatool() {
  echo "Hipótesis de laboratorio (NO garantiza NEW sin verificación serial):"
  echo "  OTATOOL=\$IDF_PATH/components/app_update/otatool.py"
  echo "  python3 \$OTATOOL --port \$PORT write_ota_partition --slot <N> --input <B.bin>"
  echo "  python3 \$OTATOOL --port \$PORT switch_ota_partition --slot <N>"
  echo "Luego verificar por serial: [OTA] running=… state=PENDING_VERIFY|NEW|…"
  echo "Si state no es PENDING_VERIFY tras boot → INCONCLUSIVE_TOOLCHAIN"
  if [[ -n "${OTATOOL:-}" ]]; then
    echo "OTATOOL definido: $OTATOOL"
  elif [[ -n "${IDF_PATH:-}" && -f "${IDF_PATH}/components/app_update/otatool.py" ]]; then
    echo "Encontrado: $IDF_PATH/components/app_update/otatool.py"
  else
    echo "otatool.py no está en el package Arduino PlatformIO de este repo; requiere ESP-IDF."
  fi
}

case "$CMD" in
  flash-id)       cmd_flash_id ;;
  backup)         cmd_backup ;;
  restore)        cmd_restore ;;
  hint-otatool)   cmd_hint_otatool ;;
  print-protocol) print_protocol ;;
  ""|-h|--help)
    sed -n '1,30p' "$0"
    exit 0
    ;;
  *)
    echo "Comando desconocido: $CMD" >&2
    exit 1
    ;;
esac
