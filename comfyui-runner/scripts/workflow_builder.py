"""Build and parameterize ComfyUI API workflow JSON for ACE-Step 1.5."""

from __future__ import annotations

import copy
import json
import re
from pathlib import Path
from typing import Any

DEFAULT_WORKFLOW_PATH = Path(__file__).resolve().parent.parent / "workflows" / "acestep_1_5_api.json"
REF_WORKFLOW_PATH = Path(__file__).resolve().parent.parent / "workflows" / "acestep_1_5_ref_audio_api.json"
XL_SFT_WORKFLOW_PATH = Path(__file__).resolve().parent.parent / "workflows" / "acestep_1_5_xl_sft_api.json"

VALID_ROOTS = {
    "c": "C", "c#": "C#", "db": "Db", "d": "D", "d#": "D#", "eb": "Eb",
    "e": "E", "f": "F", "f#": "F#", "gb": "Gb", "g": "G", "g#": "G#",
    "ab": "Ab", "a": "A", "a#": "A#", "bb": "Bb", "b": "B",
}
VALID_LANGUAGES = {
    "ar", "az", "bg", "bn", "ca", "cs", "da", "de", "el", "en", "es", "fa",
    "fi", "fr", "he", "hi", "hr", "ht", "hu", "id", "is", "it", "ja", "ko",
    "la", "lt", "ms", "ne", "nl", "no", "pa", "pl", "pt", "ro", "ru", "sa",
    "sk", "sr", "sv", "sw", "ta", "te", "th", "tl", "tr", "uk", "ur", "vi",
    "yue", "zh", "unknown",
}
VALID_TIME_SIGNATURES = {"2", "3", "4", "6"}


def normalize_keyscale(raw: str | None, fallback: str = "C major") -> str:
    """Normalize keyscale string (e.g. 'C Major' / 'Em') to ComfyUI ACE-Step enum."""
    if not raw or not raw.strip():
        return fallback
    text = raw.strip()
    m = re.match(r"^([A-Ga-g][#b]?)\s*(major|minor|maj|min|m)?$", text, re.IGNORECASE)
    if not m:
        return fallback
    root = VALID_ROOTS.get(m.group(1).lower())
    if not root:
        return fallback
    qual_raw = (m.group(2) or "major").lower()
    quality = "minor" if qual_raw in {"minor", "min", "m"} else "major"
    return f"{root} {quality}"


def normalize_language(raw: str | None, fallback: str = "zh") -> str:
    if not raw:
        return fallback
    val = raw.strip().lower()
    return val if val in VALID_LANGUAGES else fallback


def normalize_timesignature(raw: str | int | None, fallback: str = "4") -> str:
    val = str(raw).strip() if raw is not None else fallback
    return val if val in VALID_TIME_SIGNATURES else fallback


def build_acestep_workflow(
    *,
    tags: str,
    lyrics: str,
    bpm: int = 96,
    duration: float = 60.0,
    keyscale: str = "C major",
    language: str = "zh",
    timesignature: str | int = "4",
    seed: int = 31,
    steps: int = 8,
    cfg: float = 1.0,
    lm_cfg_scale: float = 2.0,
    shift: float = 3.0,
    sampler_name: str = "euler",
    scheduler: str = "simple",
    audio_format: str = "mp3",
    mp3_quality: str = "V0",
    generate_audio_codes: bool = True,
    filename_prefix: str = "audio/wyy_ace15",
    model_tier: str = "turbo",
    ckpt_name: str = "ace_step_1.5_turbo_aio.safetensors",
    unet_name: str = "acestep_v1.5_xl_sft_bf16.safetensors",
    clip_name1: str = "qwen_0.6b_ace15.safetensors",
    clip_name2: str = "qwen_4b_ace15.safetensors",
    vae_name: str = "ace_1.5_vae.safetensors",
    ref_audio_name: str | None = None,
    denoise: float = 1.0,
    use_ref_as_init_latent: bool = False,
    template_path: Path | None = None,
) -> dict[str, Any]:
    """Load the official ACE-Step 1.5 ComfyUI API template and inject parameters."""
    if template_path:
        path = template_path
    elif ref_audio_name:
        path = REF_WORKFLOW_PATH
    elif model_tier == "xl-sft":
        path = XL_SFT_WORKFLOW_PATH
    else:
        path = DEFAULT_WORKFLOW_PATH
    with path.open("r", encoding="utf-8") as f:
        workflow: dict[str, Any] = copy.deepcopy(json.load(f))

    safe_bpm = max(10, min(300, int(bpm)))
    safe_duration = max(1.0, min(600.0, float(duration)))
    safe_seed = max(0, int(seed))
    safe_steps = max(1, min(100, int(steps)))

    if "97" in workflow:
        workflow["97"]["inputs"]["ckpt_name"] = ckpt_name
    if "201" in workflow:
        workflow["201"]["inputs"]["unet_name"] = unet_name
    if "202" in workflow:
        workflow["202"]["inputs"]["clip_name1"] = clip_name1
        workflow["202"]["inputs"]["clip_name2"] = clip_name2
    if "203" in workflow:
        workflow["203"]["inputs"]["vae_name"] = vae_name

    enc = workflow["94"]["inputs"]
    enc["tags"] = tags.strip()
    enc["lyrics"] = lyrics.strip()
    enc["seed"] = safe_seed
    enc["bpm"] = safe_bpm
    enc["duration"] = safe_duration
    enc["timesignature"] = normalize_timesignature(timesignature)
    enc["language"] = normalize_language(language)
    enc["keyscale"] = normalize_keyscale(keyscale)
    enc["generate_audio_codes"] = bool(generate_audio_codes)
    enc["cfg_scale"] = max(0.0, float(lm_cfg_scale))

    if "78" in workflow:
        workflow["78"]["inputs"]["shift"] = max(0.1, float(shift))

    if ref_audio_name and "10" in workflow:
        workflow["10"]["inputs"]["audio"] = ref_audio_name

    if use_ref_as_init_latent and "11" in workflow:
        workflow["3"]["inputs"]["latent_image"] = ["11", 0]
    else:
        workflow["98"]["inputs"]["seconds"] = safe_duration

    sampler = workflow["3"]["inputs"]
    sampler["seed"] = safe_seed
    sampler["steps"] = safe_steps
    sampler["cfg"] = max(0.5, float(cfg))
    sampler["sampler_name"] = sampler_name
    sampler["scheduler"] = scheduler
    sampler["denoise"] = max(0.05, min(1.0, float(denoise)))

    fmt = audio_format.strip().lower()
    if fmt == "flac":
        workflow["104"] = {
            "inputs": {
                "filename_prefix": filename_prefix,
                "audio": ["18", 0],
            },
            "class_type": "SaveAudio",
            "_meta": {"title": "Save Audio (FLAC)"},
        }
    else:
        workflow["104"]["inputs"]["filename_prefix"] = filename_prefix
        workflow["104"]["inputs"]["quality"] = mp3_quality

    return workflow
