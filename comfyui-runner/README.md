# 🎹 comfyui-runner — 本地 ComfyUI + ACE-Step 1.5 生歌子项目

本子项目用于独立验证并跑通 **ComfyUI + ACE-Step 1.5** 音频生成工作流，使 `wyyyyy-dl` 主应用只负责策划与拼装标准 ComfyUI API Workflow JSON，通过 HTTP `/prompt` 投递渲染。

---

## 目录结构

```text
comfyui-runner/
├── workflows/
│   └── acestep_1_5_api.json       # 标准 ComfyUI API 格式工作流模板 (8 步 Turbo AIO)
├── scripts/
│   ├── download_models.sh         # 断点续传下载 ace_step_1.5_turbo_aio.safetensors (~9.3 GB)
│   ├── start_mac.sh               # Mac M4 Pro 原生 Metal/MPS 启动脚本 (0.0.0.0:8188)
│   ├── workflow_builder.py        # 参数校验与 ComfyUI API JSON 注入器
│   └── run_song.py                # 独立跑通一首歌的 CLI 脚本 (支持 --dump-json)
├── tests/
│   └── test_workflow_builder.py   # 工作流构建单元测试
├── outputs/                       # 本地渲染产出的 MP3 (已忽略 git & docker)
└── Dockerfile.gpu                 # Linux NVIDIA GPU 部署用镜像
```

---

## 运行方式（Apple Silicon Mac 宿主机原生 MPS）

> Mac 上 Docker 运行在 Linux VM 内，无法使用 Apple Metal GPU，因此本机推理跑在宿主机，Docker 内的 `wyy` 容器通过 `http://host.docker.internal:8188` 调用。

### 1. 下载模型权重（仅需一次）
```bash
./comfyui-runner/scripts/download_models.sh
# 若国内网络较慢，可指定 HuggingFace 镜像：
# HF_ENDPOINT=https://hf-mirror.com ./comfyui-runner/scripts/download_models.sh
```
模型将存放在：`$HOME/Documents/ComfyUI-Model/models/checkpoints/ace_step_1.5_turbo_aio.safetensors`。

### 2. 启动本地 ComfyUI 服务（监听 8188）
```bash
# 前台启动
./comfyui-runner/scripts/start_mac.sh

# 或后台启动
./comfyui-runner/scripts/start_mac.sh --bg
```

### 3. 跑通第一首歌
```bash
python3 comfyui-runner/scripts/run_song.py \
  --tags "mandopop ballad, warm acoustic guitar, upright piano, lush strings, male vocal" \
  --bpm 96 \
  --keyscale "C major" \
  --duration 45 \
  --language zh
```
生成结果会自动下载到 `comfyui-runner/outputs/`。

只导出 API JSON 预览（不提交）：
```bash
python3 comfyui-runner/scripts/run_song.py --dump-json
```

---

## Linux + NVIDIA GPU 环境（Docker Compose 一键同网段拉起）

```bash
COMFYUI_BASE_URL=http://comfyui:8188 docker compose --profile gpu up -d --build
```
