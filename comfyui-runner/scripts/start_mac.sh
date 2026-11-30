#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RUNNER_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

COMFY_DIR="${COMFYUI_APP_DIR:-$HOME/Documents/ComfyUI-Model/ComfyUI/ComfyUI}"
COMFY_BASE="${COMFYUI_BASE_DIR:-$HOME/Documents/ComfyUI-Model}"
DEFAULT_PYTHON="$COMFY_DIR/.venv/bin/python"
if [ ! -x "$DEFAULT_PYTHON" ]; then
  DEFAULT_PYTHON="$HOME/Documents/ComfyUI-Model/ComfyUI/standalone-env/bin/python"
fi
PYTHON_BIN="${COMFYUI_PYTHON:-$DEFAULT_PYTHON}"
OUTPUT_DIR="${COMFYUI_OUTPUT_DIR:-$RUNNER_DIR/outputs}"
PORT="${COMFYUI_PORT:-8188}"

if [ ! -x "$PYTHON_BIN" ]; then
  echo "❌ 未找到 ComfyUI Python: $PYTHON_BIN" >&2
  exit 1
fi
if [ ! -f "$COMFY_DIR/main.py" ]; then
  echo "❌ 未找到 ComfyUI main.py: $COMFY_DIR/main.py" >&2
  exit 1
fi

mkdir -p "$COMFY_BASE/custom_nodes" "$COMFY_BASE/models/checkpoints" "$COMFY_BASE/input" "$OUTPUT_DIR"

# 限制 PyTorch MPS 内存水位线与进程 RSS 硬上限 (48GB * 0.5 = 24GB)
export PYTORCH_MPS_HIGH_WATERMARK_RATIO="${PYTORCH_MPS_HIGH_WATERMARK_RATIO:-0.5}"
export PYTORCH_MPS_LOW_WATERMARK_RATIO="${PYTORCH_MPS_LOW_WATERMARK_RATIO:-0.3}"
export COMFYUI_MAX_RAM_GB="${COMFYUI_MAX_RAM_GB:-24.0}"

CMD=(
  "$PYTHON_BIN" "$SCRIPT_DIR/launch_comfyui_safe.py" "$COMFY_DIR/main.py"
  --listen 0.0.0.0
  --port "$PORT"
  --lowvram
  --base-directory "$COMFY_BASE"
  --output-directory "$OUTPUT_DIR"
)

if [ "${1:-}" = "--bg" ]; then
  LOG_FILE="${COMFYUI_LOG:-/tmp/comfyui_runner.log}"
  nohup "${CMD[@]}" > "$LOG_FILE" 2>&1 &
  echo "🚀 ComfyUI 已后台启动 (PID=$!), 端口: $PORT, 日志: $LOG_FILE"
else
  echo "🚀 启动原生 ComfyUI (Apple Silicon MPS): http://0.0.0.0:$PORT"
  exec "${CMD[@]}"
fi
