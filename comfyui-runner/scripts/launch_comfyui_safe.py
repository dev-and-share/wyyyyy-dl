#!/usr/bin/env python3
"""Launch ComfyUI with a hard 24 GB RSS memory watchdog + MPS watermark cap."""

from __future__ import annotations

import os
import resource
import runpy
import sys
import threading
import time
from pathlib import Path


def start_memory_watchdog(max_gb: float = 24.0) -> None:
    limit_bytes = int(max_gb * (1024 ** 3))
    try:
        import psutil
        proc = psutil.Process(os.getpid())
        get_rss = lambda: proc.memory_info().rss
    except Exception:
        get_rss = lambda: resource.getrusage(resource.RUSAGE_SELF).ru_maxrss

    def _watch() -> None:
        while True:
            rss = get_rss()
            if rss > limit_bytes:
                gb = rss / (1024 ** 3)
                print(f"🛑 [ComfyUI Watchdog] RSS {gb:.2f} GB 超过上限 {max_gb:.1f} GB，立即退出保护系统！", file=sys.stderr, flush=True)
                os._exit(137)
            time.sleep(1.0)

    threading.Thread(target=_watch, daemon=True).start()


def main() -> None:
    if len(sys.argv) < 2:
        print("Usage: launch_comfyui_safe.py <comfyui_main.py> [args...]", file=sys.stderr)
        sys.exit(2)

    os.environ.setdefault("PYTORCH_MPS_HIGH_WATERMARK_RATIO", "0.5")
    os.environ.setdefault("PYTORCH_MPS_LOW_WATERMARK_RATIO", "0.3")
    max_gb = float(os.environ.get("COMFYUI_MAX_RAM_GB", "24.0"))
    start_memory_watchdog(max_gb)

    main_py = str(Path(sys.argv[1]).resolve())
    comfy_dir = str(Path(main_py).parent)
    if comfy_dir not in sys.path:
        sys.path.insert(0, comfy_dir)

    sys.argv = [main_py] + sys.argv[2:]
    runpy.run_path(main_py, run_name="__main__")


if __name__ == "__main__":
    main()
