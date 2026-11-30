#!/usr/bin/env bash
set -euo pipefail

PROFILE="${1:-turbo}"
MODEL_BASE="${COMFYUI_BASE_DIR:-$HOME/Documents/ComfyUI-Model}"
HF_BASE="${HF_ENDPOINT:-https://huggingface.co}"

download_file() {
  local repo_path="$1"
  local dest_dir="$2"
  local filename
  filename="$(basename "$repo_path")"
  local target_file="$dest_dir/$filename"
  local url="$HF_BASE/Comfy-Org/ACE-Step-1.5/resolve/main/$repo_path"

  mkdir -p "$dest_dir"
  echo "📥 下载 $filename -> $target_file"
  echo "   URL: $url"
  curl -C - -L --fail --progress-bar -o "$target_file" "$url"
  echo "✅ 完成: $target_file"
}

download_turbo() {
  download_file "checkpoints/ace_step_1.5_turbo_aio.safetensors" "$MODEL_BASE/models/checkpoints"
}

download_xl_sft() {
  download_file "split_files/vae/ace_1.5_vae.safetensors" "$MODEL_BASE/models/vae"
  download_file "split_files/text_encoders/qwen_0.6b_ace15.safetensors" "$MODEL_BASE/models/text_encoders"
  download_file "split_files/text_encoders/qwen_4b_ace15.safetensors" "$MODEL_BASE/models/text_encoders"
  download_file "split_files/diffusion_models/acestep_v1.5_xl_sft_bf16.safetensors" "$MODEL_BASE/models/diffusion_models"
}

case "$PROFILE" in
  turbo)
    download_turbo
    ;;
  xl-sft)
    download_xl_sft
    ;;
  all)
    download_turbo
    download_xl_sft
    ;;
  *)
    echo "用法: $0 [turbo|xl-sft|all]" >&2
    exit 1
    ;;
esac
