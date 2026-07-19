#!/usr/bin/env bash
# lab-ota-rollback.sh — Operaciones de laboratorio 023-B1c (ESP32-S3).
#
# Nunca asume flash 4 MB: usa flash_id y pide confirmación humana antes de
# cualquier acceso a puerto o escritura. No usa MQTT ni Update.*.
#
# Uso:
#   ./scripts/lab-ota-rollback.sh flash-id         --port /dev/cu.usbmodemXXXX
#   ./scripts/lab-ota-rollback.sh backup           --port … --out ./lab_backup.bin
#   ./scripts/lab-ota-rollback.sh restore          --port … --in  ./lab_backup.bin
#   ./scripts/lab-ota-rollback.sh write-ota        --port … --slot 0|1 [--in firmware.bin]
#   ./scripts/lab-ota-rollback.sh flash-bootloader --port … [--env dev]
#   ./scripts/lab-ota-rollback.sh erase-otadata    --port …
#   ./scripts/lab-ota-rollback.sh candidate-serial --port …   # LAB_OTA_CANDIDATE
#   ./scripts/lab-ota-rollback.sh status-serial    --port …
#   ./scripts/lab-ota-rollback.sh slots-serial     --port …
#   ./scripts/lab-ota-rollback.sh hint-otatool
#   ./scripts/lab-ota-rollback.sh print-protocol
#
# Variables opcionales:
#   ESPTOOL   comando completo a esptool (si se define, se usa tal cual)
#   PYTHON    intérprete CON pyserial (evita python3 del Homebrew sin serial)
#   OTATOOL   ruta a otatool.py de ESP-IDF (write_ota / erase_otadata; NO switch)
#   CHIP      default esp32s3
#   OTADATA_OFFSET / OTADATA_SIZE  default min_spiffs 0xe000 / 0x2000
#   BOOTLOADER_OFFSET default 0x0 (ESP32-S3)
#   PIO_ENV / --env   default dev (ruta .pio/build/<env>/bootloader.bin)
#
# Si falla "No module named serial":
#   source /ruta/firmware/.venv/bin/activate
#   o: PYTHON=/ruta/firmware/.venv/bin/python ./scripts/lab-ota-rollback.sh ...

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CHIP="${CHIP:-esp32s3}"
BAUD="${BAUD:-460800}"
PORT=""
OUT=""
IN_FILE=""
PIO_ENV="${PIO_ENV:-dev}"
OTA_SLOT=""
CMD="${1:-}"

shift || true

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --out)  OUT="$2"; shift 2 ;;
    --in)   IN_FILE="$2"; shift 2 ;;
    --baud) BAUD="$2"; shift 2 ;;
    --env)  PIO_ENV="$2"; shift 2 ;;
    --slot) OTA_SLOT="$2"; shift 2 ;;
    -h|--help)
      sed -n '1,45p' "$0"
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

# Python con pyserial — no usar el python3 del sistema sin deps.
resolve_python() {
  local candidate
  local mono_root
  mono_root="$(cd "$ROOT/../.." 2>/dev/null && pwd)"
  local -a candidates=(
    "${PYTHON:-}"
    "${VIRTUAL_ENV:+$VIRTUAL_ENV/bin/python}"
    "$ROOT/.venv/bin/python"
    "$ROOT/.venv/bin/python3"
    "${mono_root}/firmware/.venv/bin/python"
    "${mono_root}/Hidrolisis/firmware/.venv/bin/python"
  )
  # worktree: …/Hidrolisis-motor-rs485/firmware → sibling Hidrolisis
  local sibling
  sibling="$(cd "$ROOT/../.." 2>/dev/null && pwd)/Hidrolisis/firmware/.venv/bin/python"
  candidates+=("$sibling")
  # Documents/Hidrolisis vs Documents/Hidrolisis-motor-rs485
  candidates+=("$(cd "$ROOT/../.." && pwd)/../Hidrolisis/firmware/.venv/bin/python")
  candidates+=("$HOME/Documents/Hidrolisis/firmware/.venv/bin/python")

  for candidate in "${candidates[@]}"; do
    [[ -n "$candidate" && -x "$candidate" ]] || continue
    if "$candidate" -c "import serial" >/dev/null 2>&1; then
      echo "$candidate"
      return 0
    fi
  done
  echo "ERROR: no hay Python con el módulo 'serial' (pyserial)." >&2
  echo "  source <repo>/firmware/.venv/bin/activate" >&2
  echo "  o PYTHON=<venv>/bin/python $0 ..." >&2
  exit 1
}

resolve_esptool() {
  if [[ -n "${ESPTOOL:-}" ]]; then
    echo "$ESPTOOL"
    return
  fi
  local py
  py="$(resolve_python)"
  local pio_tool="$HOME/.platformio/packages/tool-esptoolpy/esptool.py"
  if [[ -f "$pio_tool" ]]; then
    echo "$py $pio_tool"
    return
  fi
  if "$py" -c "import esptool" >/dev/null 2>&1; then
    echo "$py -m esptool"
    return
  fi
  echo "ERROR: esptool no encontrado. Defina ESPTOOL=..." >&2
  exit 1
}

ESPTOOL_CMD="$(resolve_esptool)"
echo "[lab-ota] usando: $ESPTOOL_CMD" >&2

require_port() {
  [[ -n "$PORT" ]] || { echo "ERROR: --port requerido"; exit 1; }
}

print_protocol() {
  local doc="$ROOT/../specs/023-robust-ota/LAB_ROLLBACK_B1c.md"
  if [[ -f "$doc" ]]; then
    echo "Protocolo: $doc"
    echo "Resultados: PASS_ROLLBACK | INCONCLUSIVE_TOOLCHAIN | FAIL_ROLLBACK | ABORT_RECOVERED"
    echo "Calificación A: flash-bootloader → erase-otadata → write inactivo → LAB_OTA_CANDIDATE"
    echo "  post_set target debe ser NEW; boot → PENDING_VERIFY → VALID"
    echo "Si post_set=NEW y boot≠PENDING: bootloader Arduino sin promoción (INCONCLUSIVE)."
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

# Envía una línea por USB-CDC y muestra salida unos segundos.
serial_send_line() {
  local line="$1"
  local wait_s="${2:-8}"
  local py
  py="$(resolve_python)"
  require_port
  "$py" - "$PORT" "$line" "$wait_s" <<'PY'
import sys, time
import serial

port, line, wait_s = sys.argv[1], sys.argv[2], float(sys.argv[3])
ser = serial.Serial(port, 115200, timeout=0.2)
time.sleep(0.4)
# Vaciar buffer residual
ser.reset_input_buffer()
payload = (line.strip() + "\n").encode("ascii")
ser.write(payload)
ser.flush()
print(f"[lab-ota] enviado: {line!r}", flush=True)
deadline = time.time() + wait_s
while time.time() < deadline:
    chunk = ser.read(512)
    if chunk:
        sys.stdout.write(chunk.decode("utf-8", errors="replace"))
        sys.stdout.flush()
    else:
        time.sleep(0.05)
ser.close()
PY
}

cmd_status_serial() {
  require_port
  confirm "Abrir serial port=$PORT y enviar LAB_OTA_STATUS (solo lectura de logs ~8s)."
  serial_send_line "LAB_OTA_STATUS" 8
  echo ""
  echo "Busque: [OTA] running=… state=PENDING_VERIFY|VALID|UNDEFINED|NEW|…"
}

cmd_slots_serial() {
  require_port
  confirm "Abrir serial port=$PORT y enviar LAB_OTA_SLOTS (diagnóstico running/next_update)."
  serial_send_line "LAB_OTA_SLOTS" 8
}

resolve_otatool() {
  if [[ -n "${OTATOOL:-}" && -f "${OTATOOL}" ]]; then
    echo "$OTATOOL"
    return 0
  fi
  if [[ -n "${IDF_PATH:-}" && -f "${IDF_PATH}/components/app_update/otatool.py" ]]; then
    echo "${IDF_PATH}/components/app_update/otatool.py"
    return 0
  fi
  if [[ -f /tmp/esp-idf-lab/components/app_update/otatool.py ]]; then
    echo /tmp/esp-idf-lab/components/app_update/otatool.py
    return 0
  fi
  return 1
}

# otatool.py importa parttool desde components/partition_table
export_otatool_pythonpath() {
  local otatool_py="$1"
  local idf_root
  idf_root="$(cd "$(dirname "$otatool_py")/../.." && pwd)"
  export PYTHONPATH="${idf_root}/components/partition_table:${idf_root}/components/app_update:${PYTHONPATH:-}"
  echo "[lab-ota] PYTHONPATH += partition_table + app_update ($idf_root)" >&2
}

# Offsets min_spiffs (app0/app1) — fallback si otatool falla
ota_slot_offset() {
  case "$1" in
    0) echo 0x10000 ;;
    1) echo 0x1f0000 ;;
    *) return 1 ;;
  esac
}

cmd_write_ota() {
  require_port
  [[ -n "$OTA_SLOT" ]] || { echo "ERROR: --slot 0|1 requerido"; exit 1; }
  local bin_path="${IN_FILE:-$ROOT/.pio/build/${PIO_ENV}/firmware.bin}"
  [[ -f "$bin_path" ]] || { echo "ERROR: no existe $bin_path (pio run -e $PIO_ENV o --in)"; exit 1; }

  local sz sha=""
  sz="$(wc -c < "$bin_path" | tr -d ' ')"
  if command -v shasum >/dev/null 2>&1; then
    sha="$(shasum -a 256 "$bin_path" | awk '{print $1}')"
  fi
  local off
  off="$(ota_slot_offset "$OTA_SLOT")" || { echo "ERROR: --slot debe ser 0 o 1"; exit 1; }

  echo "[lab-ota] write-ota slot=$OTA_SLOT offset=$off ← $bin_path ($sz bytes)"
  [[ -n "$sha" ]] && echo "[lab-ota] SHA-256: $sha"
  echo "[lab-ota] Usa esptool directo (otatool del checkout lab suele romper: \$IDF_PATH literal)."
  confirm "DESTRUCTIVO: write_flash $off ← firmware slot $OTA_SLOT port=$PORT (no cambia boot seq)."

  # shellcheck disable=SC2086
  $ESPTOOL_CMD --chip "$CHIP" --port "$PORT" --baud "$BAUD" write_flash "$off" "$bin_path"
  echo "write-ota OK. Luego candidate-serial; boot del slot debe mostrar verifyRollbackLater=deferred."
}

cmd_erase_otadata() {
  require_port
  local otadata_off="${OTADATA_OFFSET:-0xe000}"
  local otadata_sz="${OTADATA_SIZE:-0x2000}"
  confirm "DESTRUCTIVO: borrar partición otadata en port=$PORT (limpia seq/state; próximo boot usa default)."

  # Preferir esptool: otatool/parttool del lab checkout invoca '\$IDF_PATH/.../esptool.py' literal.
  echo "[lab-ota] erase_region $otadata_off $otadata_sz via esptool (min_spiffs)"
  # shellcheck disable=SC2086
  $ESPTOOL_CMD --chip "$CHIP" --port "$PORT" --baud "$BAUD" erase_region "$otadata_off" "$otadata_sz"
  echo ""
  echo "otadata borrada. Siguiente:"
  echo "  1) pio run -e $PIO_ENV -t upload"
  echo "  2) $0 write-ota --port $PORT --slot <inactivo> --env $PIO_ENV"
  echo "  3) $0 candidate-serial --port $PORT"
}

cmd_flash_bootloader() {
  require_port
  local bl_off="${BOOTLOADER_OFFSET:-0x0}"
  local bl_path="$ROOT/.pio/build/${PIO_ENV}/bootloader.bin"
  local part_path="$ROOT/.pio/build/${PIO_ENV}/partitions.bin"

  if [[ ! -f "$bl_path" ]]; then
    echo "ERROR: no existe $bl_path"
    echo "  Ejecute primero: pio run -e $PIO_ENV"
    exit 1
  fi

  local bl_sha=""
  if command -v shasum >/dev/null 2>&1; then
    bl_sha="$(shasum -a 256 "$bl_path" | awk '{print $1}')"
  elif command -v sha256sum >/dev/null 2>&1; then
    bl_sha="$(sha256sum "$bl_path" | awk '{print $1}')"
  fi

  local sz
  sz="$(wc -c < "$bl_path" | tr -d ' ')"
  echo "[lab-ota] bootloader: $bl_path ($sz bytes)"
  [[ -n "$bl_sha" ]] && echo "[lab-ota] SHA-256: $bl_sha"
  echo "[lab-ota] Nota: Arduino-PIO suele usar bootloader precompilado del package;"
  echo "         reflash documenta el intento. Si post_set=NEW y boot≠PENDING → INCONCLUSIVE."

  confirm "DESTRUCTIVO: write_flash $bl_off ← bootloader.bin (env=$PIO_ENV) en port=$PORT chip=$CHIP"

  # shellcheck disable=SC2086
  $ESPTOOL_CMD --chip "$CHIP" --port "$PORT" --baud "$BAUD" write_flash "$bl_off" "$bl_path"
  echo "bootloader.bin escrito en $bl_off."

  if [[ -f "$part_path" ]]; then
    echo ""
    local answer=""
    echo "¿También flashear partitions.bin en 0x8000 (env=$PIO_ENV)? Recomendado."
    read -r -p "Escriba 'yes' para partitions, u otra cosa para omitir: " answer
    if [[ "$answer" == "yes" ]]; then
      # shellcheck disable=SC2086
      $ESPTOOL_CMD --chip "$CHIP" --port "$PORT" --baud "$BAUD" write_flash 0x8000 "$part_path"
      echo "partitions.bin escrito en 0x8000."
    else
      echo "partitions omitido."
    fi
  fi

  echo ""
  echo "Bootloader flasheado. Anote SHA en bitácora. Siguiente:"
  echo "  $0 erase-otadata --port $PORT"
  echo "  pio run -e $PIO_ENV -t upload --upload-port $PORT"
  echo "  write_ota_partition slot inactivo + $0 candidate-serial --port $PORT"
}

cmd_candidate_serial() {
  require_port
  confirm "Enviar LAB_OTA_CANDIDATE en port=$PORT (reinicia el DUT si el slot inactivo tiene imagen válida)."
  echo "Prerequisite: otadata limpia (recomendado) + .bin en slot inactivo (write, no switch)."
  echo "Observe en la captura: post_set target=… state=NEW  (si no es NEW, el bootloader no podrá promover PENDING)."
  serial_send_line "LAB_OTA_CANDIDATE" 15
  echo ""
  echo "Tras reboot: state=PENDING_VERIFY. Si VALID/UNDEFINED sin PENDING → INCONCLUSIVE (no B)."
}

cmd_hint_otatool() {
  echo "Preferir el wrapper del script (arregla PYTHONPATH/parttool):"
  echo "  $0 write-ota --port \$PORT --slot 1 --env dev"
  echo ""
  echo "NO use switch_ota_partition para calificar."
  echo "Gates: mismo bin con verifyRollbackLater=deferred en AMBOS slots →"
  echo "  post_set=NEW → boot PENDING_VERIFY → confirm VALID."
  if otatool_py="$(resolve_otatool)"; then
    echo "otatool: $otatool_py"
  else
    echo "otatool no encontrado; write-ota usará esptool write_flash a 0x10000/0x1f0000."
  fi
}

case "$CMD" in
  flash-id)         cmd_flash_id ;;
  backup)           cmd_backup ;;
  restore)          cmd_restore ;;
  write-ota)        cmd_write_ota ;;
  flash-bootloader) cmd_flash_bootloader ;;
  erase-otadata)    cmd_erase_otadata ;;
  candidate-serial) cmd_candidate_serial ;;
  status-serial)    cmd_status_serial ;;
  slots-serial)     cmd_slots_serial ;;
  hint-otatool)     cmd_hint_otatool ;;
  print-protocol)   print_protocol ;;
  ""|-h|--help)
    sed -n '1,45p' "$0"
    exit 0
    ;;
  *)
    echo "Comando desconocido: $CMD" >&2
    exit 1
    ;;
esac
