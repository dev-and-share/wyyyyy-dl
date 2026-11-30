#!/Users/houtokki/Documents/ComfyUI-Model/ComfyUI/ComfyUI/.venv/bin/python
"""Extract musical understanding (BPM, keyscale, caption, lyrics) from an audio file using ACE-Step 1.5.

Memory-safe staged loader:
- Sets PYTORCH_MPS_HIGH_WATERMARK_RATIO=0.35 before importing torch
- Stage 1 (~0.5 GB): loads only vae.* + model.diffusion_model.tokenizer.* to tokenize audio, then frees them
- Stage 2 (~3.6 GB): loads only text_encoders.qwen3_2b.* in bfloat16 (no FixedKV pre-allocation) to decode text
"""

from __future__ import annotations

import argparse
import gc
import json
import os
import re
import resource
import sys
import threading
import time
from pathlib import Path
from typing import Any

# 必须在 import torch 之前限制 Apple Silicon MPS 统一内存水位上限 (48GB * 0.5 = 24GB)
os.environ.setdefault("PYTORCH_MPS_HIGH_WATERMARK_RATIO", "0.5")
os.environ.setdefault("PYTORCH_MPS_LOW_WATERMARK_RATIO", "0.3")


def start_memory_watchdog(max_gb: float = 24.0) -> None:
    """后台守护线程：每 0.5 秒检查真实物理内存 RSS，超过 max_gb 立刻自断熔断。"""
    limit_bytes = int(max_gb * (1024 ** 3))
    try:
        import psutil
        proc = psutil.Process(os.getpid())
        get_rss = lambda: proc.memory_info().rss
    except Exception:
        # macOS ru_maxrss 单位为字节
        get_rss = lambda: resource.getrusage(resource.RUSAGE_SELF).ru_maxrss

    def _watch() -> None:
        while True:
            rss = get_rss()
            if rss > limit_bytes:
                gb = rss / (1024 ** 3)
                print(f"🛑 [MemoryWatchdog] RSS {gb:.2f} GB 超过上限 {max_gb:.1f} GB，立即自我熔断退出！", file=sys.stderr, flush=True)
                os._exit(137)
            time.sleep(0.5)

    t = threading.Thread(target=_watch, daemon=True)
    t.start()

import torch
import torchaudio
import yaml
from safetensors import safe_open

COMFY_DIR = Path(os.environ.get("COMFYUI_APP_DIR", Path.home() / "Documents/ComfyUI-Model/ComfyUI/ComfyUI"))
DEFAULT_CKPT = Path(os.environ.get("COMFYUI_BASE_DIR", Path.home() / "Documents/ComfyUI-Model")) / "models/checkpoints/ace_step_1.5_turbo_aio.safetensors"
AUDIO_START_ID = 151669
EOS_TOKEN_ID = 151645
UNDERSTAND_INSTRUCTION = "Understand the given musical conditions and describe the audio semantics accordingly:"

if str(COMFY_DIR) not in sys.path:
    sys.path.insert(0, str(COMFY_DIR))


def parse_understand_output(raw_text: str) -> dict[str, Any]:
    result: dict[str, Any] = {"rawText": raw_text.strip()}

    think_match = re.search(r"<think>(.*?)</think>", raw_text, re.DOTALL)
    if think_match:
        yaml_str = think_match.group(1).strip()
        try:
            metas = yaml.safe_load(yaml_str) or {}
            if isinstance(metas, dict):
                result.update(metas)
        except Exception:
            result["thinkRaw"] = yaml_str

    cap_match = re.search(r"#\s*Caption\s*\n(.*?)(?=\n#\s*Lyric|\Z)", raw_text, re.DOTALL | re.IGNORECASE)
    if cap_match:
        result["caption"] = cap_match.group(1).strip()

    lyr_match = re.search(r"#\s*Lyric\s*\n(.*)\Z", raw_text, re.DOTALL | re.IGNORECASE)
    if lyr_match:
        result["lyrics"] = lyr_match.group(1).strip()

    return result


def extract_audio_codes(ckpt_path: Path, audio_path: Path, max_seconds: float) -> tuple[list[int], float]:
    """Stage 1: Load ONLY VAE (~0.32 GB) + AceStepAudioTokenizer (~0.15 GB) on CPU/MPS, tokenize, and free."""
    import comfy.ops
    import comfy.sd
    from comfy.ldm.ace.ace_step15 import AceStepAudioTokenizer
    from comfy_extras.nodes_audio import load as load_audio

    vae_sd: dict[str, torch.Tensor] = {}
    tok_sd: dict[str, torch.Tensor] = {}
    with safe_open(str(ckpt_path), framework="pt", device="cpu") as f:
        for k in f.keys():
            if k.startswith("vae."):
                vae_sd[k[4:]] = f.get_tensor(k)
            elif k.startswith("model.diffusion_model.tokenizer."):
                tok_sd[k[len("model.diffusion_model.tokenizer."):]] = f.get_tensor(k)

    vae = comfy.sd.VAE(sd=vae_sd)
    del vae_sd

    wav, sr = load_audio(str(audio_path))
    target_sr = getattr(vae, "audio_sample_rate", 48000)
    if sr != target_sr:
        wav = torchaudio.functional.resample(wav, sr, target_sr)

    max_samples = int(max_seconds * target_sr)
    if wav.shape[-1] > max_samples:
        wav = wav[..., :max_samples]
    if wav.shape[0] == 1:
        wav = wav.repeat(2, 1)
    elif wav.shape[0] > 2:
        wav = wav[:2]

    analyzed_sec = round(wav.shape[-1] / target_sr, 2)
    with torch.no_grad():
        latents = vae.encode(wav.unsqueeze(0).movedim(1, -1))
    del vae, wav
    gc.collect()

    tokenizer = AceStepAudioTokenizer(
        audio_acoustic_hidden_dim=64,
        hidden_size=2048,
        pool_window_size=5,
        fsq_dim=2048,
        fsq_levels=[8, 8, 8, 5, 5, 5],
        fsq_input_num_quantizers=1,
        num_layers=2,
        head_dim=128,
        rms_norm_eps=1e-6,
        dtype=torch.float32,
        device="cpu",
        operations=comfy.ops.disable_weight_init,
    )
    tokenizer.load_state_dict(tok_sd, strict=True)
    tokenizer.eval()
    del tok_sd

    with torch.no_grad():
        _, indices = tokenizer.tokenize(latents.float().movedim(-1, -2))
    codes = [AUDIO_START_ID + int(x) for x in indices.flatten().tolist()]

    del tokenizer, latents, indices
    gc.collect()
    return codes, analyzed_sec


def decode_understanding_text(ckpt_path: Path, audio_code_ids: list[int], max_new_tokens: int) -> str:
    """Stage 2: Load ONLY qwen3_2b (~3.5 GB bfloat16) without FixedKV pre-allocation and generate text."""
    import comfy.model_management
    import comfy.ops
    import comfy.text_encoders.llama
    from comfy.text_encoders.ace15 import Qwen3_2B_ACE15
    from comfy.text_encoders.anima import Qwen3Tokenizer

    device = torch.device("mps") if torch.backends.mps.is_available() else torch.device("cpu")
    dtype = torch.bfloat16

    q2b_sd: dict[str, torch.Tensor] = {}
    with safe_open(str(ckpt_path), framework="pt", device="cpu") as f:
        for k in f.keys():
            if k.startswith("text_encoders.qwen3_2b."):
                q2b_sd[k[len("text_encoders.qwen3_2b."):]] = f.get_tensor(k).to(dtype=dtype)

    lm_model = Qwen3_2B_ACE15(device="cpu", dtype=dtype, model_options={})
    lm_model.load_state_dict(q2b_sd, strict=False)
    del q2b_sd
    gc.collect()

    lm_model.to(device)
    lm_model.eval()
    lm_model.transformer.model.fixed_kv = False
    lm_model.transformer.model.prefetch_dynamic_vbars = False
    lm_model.transformer.model.graph_dynamic_vbar_blocks = False

    qwen_tok = Qwen3Tokenizer().tokenizer
    prefix = f"<|im_start|>system\n# Instruction\n{UNDERSTAND_INSTRUCTION}\n\n<|im_end|>\n<|im_start|>user\n"
    suffix = "<|im_end|>\n<|im_start|>assistant\n"
    prompt_ids = (
        qwen_tok.encode(prefix, add_special_tokens=False)
        + audio_code_ids
        + qwen_tok.encode(suffix, add_special_tokens=False)
    )

    ids_tensor = torch.tensor([prompt_ids], device=device, dtype=torch.long)
    embed_weight = lm_model.transformer.model.embed_tokens.weight
    generated: list[int] = []

    with torch.no_grad():
        embeds = lm_model.transformer.get_input_embeddings()(ids_tensor, out_dtype=dtype)
        past_key_values = lm_model.transformer.model.init_kv_cache(1, len(prompt_ids) + max_new_tokens, device, dtype)
        attention_mask = torch.ones((1, len(prompt_ids)), device=device, dtype=torch.long)

        for _step in range(max_new_tokens):
            outputs = lm_model.transformer(
                None,
                attention_mask,
                embeds=embeds,
                num_tokens=None,
                intermediate_output=None,
                dtype=dtype,
                embeds_info=None,
                past_key_values=past_key_values,
            )
            past_key_values = outputs[2]
            hidden = outputs[0][:, -1:, :]
            w = embed_weight[:AUDIO_START_ID].to(device=hidden.device, dtype=hidden.dtype)
            logits = torch.nn.functional.linear(hidden, w, None)[:, -1, :]
            next_id = int(torch.argmax(logits, dim=-1).item())
            if next_id in (EOS_TOKEN_ID, 151643):
                break
            generated.append(next_id)
            next_tensor = torch.tensor([[next_id]], device=device, dtype=torch.long)
            embeds = lm_model.transformer.get_input_embeddings()(next_tensor, out_dtype=dtype)
            attention_mask = torch.cat([attention_mask, torch.ones((1, 1), device=device, dtype=attention_mask.dtype)], dim=1)

    del lm_model, past_key_values, embeds, attention_mask
    if torch.backends.mps.is_available():
        torch.mps.empty_cache()
    gc.collect()

    return qwen_tok.decode(generated, skip_special_tokens=False)


def main() -> int:
    parser = argparse.ArgumentParser(description="Analyze an MP3/WAV file using ACE-Step 1.5 (memory-safe staged mode)")
    parser.add_argument("audio_path", type=Path, help="Path to local MP3/WAV/FLAC file")
    parser.add_argument("--ckpt", type=Path, default=DEFAULT_CKPT)
    parser.add_argument("--max-seconds", type=float, default=60.0, help="Max audio seconds to tokenize (default 60s)")
    parser.add_argument("--max-tokens", type=int, default=512)
    parser.add_argument("--max-ram-gb", type=float, default=24.0, help="Hard RSS memory limit in GB (default 24 GB)")
    parser.add_argument("--out-json", type=Path, help="Optional path to save JSON output")
    args = parser.parse_args()

    start_memory_watchdog(args.max_ram_gb)

    if not args.audio_path.is_file():
        raise FileNotFoundError(f"音频文件不存在: {args.audio_path}")
    if not args.ckpt.is_file():
        raise FileNotFoundError(f"模型文件不存在: {args.ckpt}")

    t0 = time.time()
    audio_codes, analyzed_sec = extract_audio_codes(args.ckpt, args.audio_path, args.max_seconds)
    raw_text = decode_understanding_text(args.ckpt, audio_codes, args.max_tokens)

    parsed = parse_understand_output(raw_text)
    parsed["audioFile"] = str(args.audio_path)
    parsed["analyzedSeconds"] = analyzed_sec
    parsed["audioCodesCount"] = len(audio_codes)
    parsed["peakRssGb"] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024 ** 3), 2)
    parsed["elapsedSeconds"] = round(time.time() - t0, 2)

    out_str = json.dumps(parsed, ensure_ascii=False, indent=2)
    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(out_str, encoding="utf-8")
    print(out_str)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(f"❌ {exc}", file=sys.stderr)
        sys.exit(1)
