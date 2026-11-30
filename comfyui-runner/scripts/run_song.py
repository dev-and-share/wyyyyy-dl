#!/usr/bin/env python3
"""Submit a single song generation job to ComfyUI (ACE-Step 1.5) and download output MP3."""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

from workflow_builder import build_acestep_workflow

DEFAULT_OUTPUT_DIR = Path(__file__).resolve().parent.parent / "outputs"


def http_json(url: str, payload: dict[str, Any] | None = None, timeout: int = 30) -> Any:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if payload is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method="POST" if data else "GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _node_combo_options(base_url: str, node_name: str, input_key: str) -> list[str]:
    info = http_json(f"{base_url}/object_info/{node_name}", timeout=10)
    return (
        info.get(node_name, {})
        .get("input", {})
        .get("required", {})
        .get(input_key, [[]])[0]
    )


def check_comfyui_ready(
    base_url: str,
    required_ckpt: str,
    *,
    model_tier: str = "turbo",
    unet_name: str = "acestep_v1.5_xl_sft_bf16.safetensors",
    clip_names: tuple[str, str] = ("qwen_0.6b_ace15.safetensors", "qwen_4b_ace15.safetensors"),
    vae_name: str = "ace_1.5_vae.safetensors",
) -> None:
    try:
        stats = http_json(f"{base_url}/system_stats", timeout=5)
        devices = stats.get("devices", [])
        dev_str = ", ".join(f"{d.get('name')} ({d.get('type')})" for d in devices) or "unknown"
        print(f"✅ ComfyUI 在线: {base_url} | 设备: {dev_str}")
    except Exception as exc:
        raise RuntimeError(
            f"无法连接 ComfyUI ({base_url}): {exc}\n"
            "请先启动宿主机 ComfyUI：./comfyui-runner/scripts/start_mac.sh"
        ) from exc

    if model_tier == "xl-sft":
        missing = []
        unets = _node_combo_options(base_url, "UNETLoader", "unet_name")
        clips1 = _node_combo_options(base_url, "DualCLIPLoader", "clip_name1")
        vaes = _node_combo_options(base_url, "VAELoader", "vae_name")
        if unet_name not in unets:
            missing.append(f"diffusion_models/{unet_name}")
        for cname in clip_names:
            if cname not in clips1:
                missing.append(f"text_encoders/{cname}")
        if vae_name not in vaes:
            missing.append(f"vae/{vae_name}")
        if missing:
            raise RuntimeError(
                f"ComfyUI 尚未检测到 XL SFT 模型: {missing}。\n"
                "请先运行下载脚本：./comfyui-runner/scripts/download_models.sh xl-sft"
            )
        return

    ckpts = _node_combo_options(base_url, "CheckpointLoaderSimple", "ckpt_name")
    if required_ckpt not in ckpts:
        raise RuntimeError(
            f"ComfyUI 尚未检测到模型 {required_ckpt} (当前可用: {ckpts})。\n"
            "请先运行下载脚本：./comfyui-runner/scripts/download_models.sh"
        )


def poll_until_done(base_url: str, prompt_id: str, timeout_sec: int = 600) -> dict[str, Any]:
    start = time.time()
    while time.time() - start < timeout_sec:
        history = http_json(f"{base_url}/history/{urllib.parse.quote(prompt_id)}", timeout=15)
        if prompt_id in history:
            entry = history[prompt_id]
            status = entry.get("status", {})
            if status.get("status_str") == "error":
                raise RuntimeError(f"ComfyUI 执行失败: {json.dumps(status, ensure_ascii=False)}")
            if entry.get("outputs"):
                return entry
        elapsed = int(time.time() - start)
        print(f"⏳ 等待 ComfyUI 渲染中... ({elapsed}s)")
        time.sleep(3)
    raise TimeoutError(f"等待 ComfyUI 渲染超时 ({timeout_sec}s): prompt_id={prompt_id}")


def download_audio_outputs(base_url: str, history_entry: dict[str, Any], out_dir: Path) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    saved: list[Path] = []
    outputs = history_entry.get("outputs", {})
    for _node_id, node_out in outputs.items():
        for audio_meta in node_out.get("audio", []):
            filename = audio_meta.get("filename")
            subfolder = audio_meta.get("subfolder", "")
            folder_type = audio_meta.get("type", "output")
            if not filename:
                continue
            qs = urllib.parse.urlencode({
                "filename": filename,
                "subfolder": subfolder,
                "type": folder_type,
            })
            target = out_dir / filename
            with urllib.request.urlopen(f"{base_url}/view?{qs}", timeout=60) as resp:
                target.write_bytes(resp.read())
            saved.append(target)
    return saved


def upload_audio_to_comfyui(base_url: str, audio_path: Path) -> str:
    if not audio_path.is_file():
        raise FileNotFoundError(f"参考音频不存在: {audio_path}")
    boundary = f"----wyyBoundary{uuid.uuid4().hex}"
    filename = audio_path.name
    file_bytes = audio_path.read_bytes()
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="image"; filename="{filename}"\r\n'
        f"Content-Type: audio/mpeg\r\n\r\n"
    ).encode("utf-8") + file_bytes + (
        f"\r\n--{boundary}\r\n"
        f'Content-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n'
        f"--{boundary}--\r\n"
    ).encode("utf-8")
    req = urllib.request.Request(
        f"{base_url}/upload/image",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        res = json.loads(resp.read().decode("utf-8"))
    return res["name"]


def main() -> int:
    parser = argparse.ArgumentParser(description="Run a single ACE-Step 1.5 song via ComfyUI API")
    parser.add_argument("--comfy-url", default="http://127.0.0.1:8188")
    parser.add_argument("--tags", default="mandopop ballad, warm acoustic guitar, upright piano, lush strings, heartfelt male vocal, 96 bpm")
    parser.add_argument("--lyrics", default=(
        "[Intro]\n(Warm acoustic guitar fingerpicking, gentle upright piano)\n\n"
        "[Verse 1]\n晚风吹过旧街口，路灯拉长了影子\n杯底留着一点甜，像你曾经轻声说的话\n\n"
        "[Chorus]\n原来幸福的滋味，是走过人海还有人等\n在平凡的每个黄昏，听见心跳安稳地回响\n\n"
        "[Outro]\n(Soft piano fading into silence)"
    ))
    parser.add_argument("--lyrics-file", type=Path, help="Read lyrics from a text file")
    parser.add_argument("--bpm", type=int, default=96)
    parser.add_argument("--duration", type=float, default=60.0)
    parser.add_argument("--keyscale", default="C major")
    parser.add_argument("--language", default="zh")
    parser.add_argument("--seed", type=int, default=31)
    parser.add_argument("--model-tier", choices=("turbo", "xl-sft"), default="turbo", help="Model tier: 2B turbo AIO or 4B XL SFT split")
    parser.add_argument("--steps", type=int, default=None, help="Diffusion steps (default: 8 for turbo, 50 for xl-sft)")
    parser.add_argument("--cfg", type=float, default=None, help="KSampler DiT CFG (default: 1.0 for turbo, 7.0 for xl-sft)")
    parser.add_argument("--lm-cfg", type=float, default=2.0, help="LM audio-codes CFG scale")
    parser.add_argument("--shift", type=float, default=3.0, help="ModelSamplingAuraFlow shift")
    parser.add_argument("--sampler", default="euler", help="KSampler sampler_name")
    parser.add_argument("--scheduler", default="simple", help="KSampler scheduler")
    parser.add_argument("--audio-format", choices=("mp3", "flac"), default=None, help="Output audio format (default: mp3 for turbo, flac for xl-sft)")
    parser.add_argument("--mp3-quality", choices=("V0", "128k", "320k"), default="V0", help="MP3 encoding quality")
    parser.add_argument("--prefix", default="audio/wyy_smoke")
    parser.add_argument("--ckpt", default="ace_step_1.5_turbo_aio.safetensors")
    parser.add_argument("--unet", default="acestep_v1.5_xl_sft_bf16.safetensors")
    parser.add_argument("--clip1", default="qwen_0.6b_ace15.safetensors")
    parser.add_argument("--clip2", default="qwen_4b_ace15.safetensors")
    parser.add_argument("--vae", default="ace_1.5_vae.safetensors")
    parser.add_argument("--ref-audio", type=Path, help="Local reference audio (.mp3/.wav) for ReferenceTimbreAudio")
    parser.add_argument("--denoise", type=float, default=1.0)
    parser.add_argument("--use-ref-latent", action="store_true", help="Also initialize KSampler latent from reference audio")
    parser.add_argument("--no-audio-codes", action="store_true", help="Disable LM audio code generation (useful with ref audio)")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--timeout", type=int, default=None, help="Polling timeout in seconds (default: 600 for turbo, 1800 for xl-sft)")
    parser.add_argument("--dump-json", action="store_true", help="Print API workflow JSON and exit without submitting")
    args = parser.parse_args()

    is_xl = args.model_tier == "xl-sft"
    resolved_steps = args.steps if args.steps is not None else (50 if is_xl else 8)
    resolved_cfg = args.cfg if args.cfg is not None else (7.0 if is_xl else 1.0)
    resolved_format = args.audio_format if args.audio_format is not None else ("flac" if is_xl else "mp3")
    resolved_timeout = args.timeout if args.timeout is not None else (1800 if is_xl else 600)

    lyrics = args.lyrics_file.read_text(encoding="utf-8") if args.lyrics_file else args.lyrics
    base_url = args.comfy_url.rstrip("/")

    ref_audio_name = None
    if args.ref_audio:
        if args.dump_json:
            ref_audio_name = args.ref_audio.name
        else:
            check_comfyui_ready(
                base_url,
                args.ckpt,
                model_tier=args.model_tier,
                unet_name=args.unet,
                clip_names=(args.clip1, args.clip2),
                vae_name=args.vae,
            )
            ref_audio_name = upload_audio_to_comfyui(base_url, args.ref_audio)
            print(f"📎 已上传参考音频至 ComfyUI: {ref_audio_name}")

    workflow = build_acestep_workflow(
        tags=args.tags,
        lyrics=lyrics,
        bpm=args.bpm,
        duration=args.duration,
        keyscale=args.keyscale,
        language=args.language,
        seed=args.seed,
        steps=resolved_steps,
        cfg=resolved_cfg,
        lm_cfg_scale=args.lm_cfg,
        shift=args.shift,
        sampler_name=args.sampler,
        scheduler=args.scheduler,
        audio_format=resolved_format,
        mp3_quality=args.mp3_quality,
        filename_prefix=args.prefix,
        model_tier=args.model_tier,
        ckpt_name=args.ckpt,
        unet_name=args.unet,
        clip_name1=args.clip1,
        clip_name2=args.clip2,
        vae_name=args.vae,
        ref_audio_name=ref_audio_name,
        denoise=args.denoise,
        use_ref_as_init_latent=args.use_ref_latent,
        generate_audio_codes=not args.no_audio_codes,
    )

    if args.dump_json:
        print(json.dumps({"prompt": workflow}, ensure_ascii=False, indent=2))
        return 0

    if not args.ref_audio:
        check_comfyui_ready(
            base_url,
            args.ckpt,
            model_tier=args.model_tier,
            unet_name=args.unet,
            clip_names=(args.clip1, args.clip2),
            vae_name=args.vae,
        )

    client_id = str(uuid.uuid4())
    resp = http_json(f"{base_url}/prompt", payload={"prompt": workflow, "client_id": client_id}, timeout=30)
    prompt_id = resp["prompt_id"]
    print(f"🚀 已提交 ComfyUI 任务: prompt_id={prompt_id}")

    entry = poll_until_done(base_url, prompt_id, timeout_sec=resolved_timeout)
    files = download_audio_outputs(base_url, entry, args.out_dir)
    if not files:
        print("⚠️ 任务完成但未返回音频文件输出")
        return 1

    for f in files:
        print(f"🎵 生成成功: {f} ({f.stat().st_size / 1024:.1f} KB)")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(f"❌ {exc}", file=sys.stderr)
        sys.exit(1)
