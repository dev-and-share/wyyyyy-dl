# 🎨 AI 音乐创作工坊 v2 架构设计：方案 B（一步到位 + 结构化回写 + 滑动窗口）

> **文档状态**：设计定稿（待实施）  
> **适用模块**：`wyyyyy-dl` 后端（`AiSongAnalysisService`、`AiPromptMatrixService`、`AiEngineRouter`）与前端（`AiStudioModal`、`aiStudioStore`）  
> **核心目标**：消除「提取中」重复烧 token 与中栏模板假数据问题，打通单首歌曲「元数据秒读 → 一次调用生成真实产物 → 分版本滑动窗口微调 → 全链路 Prompt 可观测」的完整闭环，并预留对 ComfyUI / ACE-Step 1.5 本地实时渲染服务的工作流 JSON 衔接。

---

## 一、 现状问题复盘

通过梳理当前实现（`AiSongAnalysisService.java`、`AiPromptMatrixService.java`、`NewApiEngine.java`、`AgyCliEngine.java`），核心断链如下：

1. **打开弹窗即强制烧 `high` token**：`aiStudioStore.open()` 每次打开新歌即自动触发 `GET /v3/ai/analyze`（`effort = high`），即便用户只是想查看或先选配置，也会先消耗一次完整分析请求；且该阶段仅发送歌名与前 800 字歌词，并未读取真实音频声学信号。
2. **阶段一分析结果未完整透传**：`buildVersionBriefingPrompt()` 仅向阶段二传入 `title / artist / estimatedKey / estimatedBpm / genre` 与前 400 字歌词，忽略了阶段一提取的 `mood`、`instrumentation`、`lyricStructure` 与 `analysisSummary`。
3. **阶段二产物与中栏脱节（最严重）**：`createProjectAndGenerateMatrix()` 虽然调用了 `engineRouter.execute(vPrompt, ...)`，但返回的 `respText` 仅写入右侧聊天记录；中栏展示的主歌词（`buildDedicatedLyrics`）、编曲说明（`buildArrangementNotes`）与三模型 Prompt 均来自硬编码模板（例如 V1 固定返回《晴天》模板歌词）。
4. **追问微调未真回写**：`refineProject()` 在满足关键词条件时，往中栏歌词与 Prompt 追加的是硬编码字符串 `refinedVerse`，而非 AI 修订后的真实产物。
5. **`NEW_API` 缺少多轮上下文**：`NewApiEngine` 每次只发送单条 `user` 消息，未携带历史 `messages[]` 与 `system` 约束。
6. **过程不可观测**：第二阶段发出的 `vPrompt` 与原始 `respText` 未做结构化留存，前端仅能看到第一阶段的 `promptUsed`，无法核对生成阶段的 Prompt、耗时与兜底状态。

---

## 二、 方案 B 总体架构：秒读元数据 + 一步到位生成

```text
[1. 打开 AI 工坊 (0 token 秒开)]
   │
   ├─► GET /v3/ai/metadata?songId=...
   │     ├─ 读取本地物理音频规格 (format / bitrate / sampleRate / duration)
   │     ├─ 拉取网易云清洗后完整歌词 (cleanLyric)
   │     └─ 查询 SQLite 缓存：是否已有 sourceAnalysis / 最新工程 project
   │
[2. 点击「生成编曲方案 / 重新生成」]
   │
   ├─► POST /v3/ai/generate (selectedModels, selectedVersions, engineType)
   │     └─ 对每个勾选的创意版本 (V1 / V2 / V3) 各发起 1 次独立 AI 调用：
   │           ├─ 输入：物理规格 + 完整歌词 + (若有缓存则注入已有 sourceAnalysis)
   │           │       + 当前版本风格定位 + 已勾选模型语法规范
   │           ├─ 输出：强制严格 JSON (首次无缓存时顺带输出 sourceAnalysis)
   │           ├─ 解析：Jackson 校验与反序列化 → 真实写入 AiVersionPlan & AiTrackPrompt
   │           └─ 审计：保存 actualPrompt / rawResponse / isFallback / tokenUsage
   │
[3. 右侧「编曲微调」 (按版本隔离 Session)]
   │
   └─► POST /v3/ai/refine
         ├─ NEW_API：State-Anchored Sliding Window (原曲画像 + 最新方案快照 + 最近 3 轮)
         ├─ LOCAL_AGY：续接 sessionId；超过轮次阈值或上下文超限时自动 Hand-off 新建会话
         └─ 输出：严格 JSON 返回更新后的版本方案，直接覆盖更新中栏与本地工程文件
```

---

## 三、 输出数据分层与结构化 JSON 契约

### 3.1 数据分层：可复用层 vs 方案变化层

| 层级 | 归属 | 核心字段 | 生命周期与复用策略 |
|---|---|---|---|
| **原曲客观层** | 曲目 (`songId`) | `title`, `artist`, `album`, `format`, `bitrate`, `sampleRate`, `duration`, `lyric` | 0 token 本地/网易云获取，永久复用 |
| **原曲画像层** (`sourceAnalysis`) | 曲目 (`songId`) | `genre`, `genreKey`, `estimatedKey`, `estimatedBpm`, `mood`, `instrumentation`, `lyricStructure`, `analysisSummary` | 首次生成时顺带产出并落盘 `ai_song_analysis`；后续补充其他版本或切换模型时直接复用（未来可接入 ACE-Step 1.5 `/understand` 物理反推覆盖） |
| **方案变化层** (`versionPlan`) | 版本 (`V1` / `V2` / `V3`) | `planTitle`, `bpm`, `musicalKey`, `arrangementNotes`, `lyricsText`, `sessionId` | 每个创意版本独立生成、独立追问微调；同版本下所有渲染模型共享同一套 `lyricsText` |
| **模型适配层** (`modelPrompts`) | 版本 × 模型 | `YuE2-3B`, `MiniMax-Music3`, `ACE-Step-1.5` 各自定制 Prompt 与超参 | 按所选模型严格对齐官方语法格式，支持单模型局部微调 |

### 3.2 阶段二 AI 强制 JSON 输出契约

调用 `generate` 时，要求 Agent 仅输出合法 JSON（首次无 `sourceAnalysis` 缓存时包含 `sourceAnalysis` 字段；已有缓存时可省略，后端直接沿用缓存）：

```json
{
  "sourceAnalysis": {
    "genre": "华语经典流行抒情",
    "genreKey": "mandopop_classic_ballad",
    "estimatedKey": "C Major",
    "estimatedBpm": 96,
    "mood": "温润叙事、真挚感怀",
    "instrumentation": "原声吉他、立式钢琴、温暖流行弦乐群",
    "lyricStructure": "Intro -> Verse 1 -> Pre-Chorus -> Chorus -> Verse 2 -> Bridge -> Final Chorus -> Outro",
    "analysisSummary": "200字左右声学与编曲鉴赏总结"
  },
  "versionPlan": {
    "planTitle": "《曲名 · 风格标题》",
    "bpm": 96,
    "musicalKey": "C Major",
    "arrangementNotes": "该版本的具体配器、和声与动态设计说明",
    "lyricsText": "[Intro]\n...\n[Verse 1]\n..."
  },
  "modelPrompts": {
    "YuE2-3B": "Style: ...\nMOTIF: ...\nCOT: ...",
    "MiniMax-Music3": "Prompt: ...",
    "ACE-Step-1.5": "[Global Metadata]\nGenre: ...\nBPM: 96\nKey: C Major\n..."
  }
}
```

### 3.3 严格「去假保真」与降级标识

* 后端解析 JSON 成功后，**100% 使用 AI 返回的 `versionPlan` 与 `modelPrompts` 写入 DB 与本地工程**，彻底移除默认用《晴天》硬编码歌词冒充 AI 产出的逻辑。
* 仅当 AI 引擎调用失败或多次重试后仍无法提取有效 JSON 时，才允许走模板降级，并且**必须在 DTO 中标记 `isFallback = true`**（同时记录 `fallbackReason`），前端卡片上显式展示「兜底模板（AI 解析失败）」徽标，绝不静默伪装。

---

## 四、 多轮微调防上下文膨胀策略

针对“同一版本下长期追问导致上下文越来越长”的问题，利用 SQLite 已持久化最新方案的特性，采用 **最新快照锚定 + 滑动窗口**：

### 4.1 `NEW_API`：State-Anchored Sliding Window

在 `NewApiEngine` 中支持传入完整 `messages[]`（不再仅发单条 `user`）：
1. **`system`**：音乐制作总监角色 + 严格 JSON 修改输出契约（支持局部修改或完整回写 `versionPlan` / `modelPrompts`）。
2. **`context`（锚定最新状态）**：注入缓存的原曲 `sourceAnalysis` + **当前版本 DB 中最新的 `planTitle`、`arrangementNotes`、`lyricsText`、`modelPrompts`**。
3. **`history`（滑动窗口）**：仅保留该版本最近 **3 轮（最多 6 条 `user/assistant`）** 历史对话，早期已生效的旧指令不再重复发送。
4. **`user`**：本次追问指令。

> **效果**：无论追问 5 轮还是 50 轮，单次请求 Token 消耗始终维持在恒定安全区间，且 AI 永远基于当前最新歌词版本做增量修改。

### 4.2 `LOCAL_AGY`：轮次阈值与超限自动 Hand-off

由于 `agy` CLI 通过 `--conversation <sessionId>` 内部维护历史，长期累加会导致变慢或截断：
1. **自动换新 Session**：当同一 `versionLabel` 下的追问轮次达到阈值（例如每 **6 轮**），或旧 `sessionId` 调用返回上下文超限错误时，后端自动不传旧 `sessionId` 发起新会话，把「原曲画像 + 最新方案快照 + 最近 2 轮指令摘要」注入新会话，并将新 `sessionId` 回写至 `ai_version_plans.session_id`。
2. **手动「压缩上下文」**：右侧 `AiChatRefineDrawer` 顶栏提供一键压缩/新开会话按钮，界面上保留全部聊天记录供用户回看，底层切换到干净的新 `sessionId`。

---

## 五、 全链路可观测性与模型语法对齐

1. **Prompt & 响应原文审计**
   * 在 `AiVersionPlanDTO` 与会话记录中补充保存 `promptUsed`、`rawResponse`、`isFallback`、`durationMs`、`tokenUsage`（`NewApiEngine` 解析 OpenAI 响应中的 `usage` 字段）。
   * 中栏方案卡片增加「查看 Prompt / 原始响应」弹窗入口，便于随时对比输入提示词、AI 原始输出与解析后成品。
2. **对齐下游真实模型语法**
   * **ACE-Step 1.5**：对齐 `ace-step/ACE-Step-1.5` 官方结构（`caption`、`lyrics`、`vocal_language`、`bpm`、`keyscale` 等元数据，及 `[verse]` / `[chorus]` / `[bridge]` 段落标签）。
   * **YuE2-3B**：对齐 `multimodal-art-projection/YuE` 官方分段与风格标签规范。
   * **ComfyUI 协同预留**：工程目录除了输出 `task_manifest.json`，未来可直接导出标准 ComfyUI API Workflow JSON（对接 `TextEncodeAceStepAudio1.5` 与 `/prompt` 接口），将「创作规划 (`wyyyyy-dl`)」与「本地模型/ComfyUI 音频渲染」彻底解耦。

---

## 六、 单曲打通实施清单（下一步落地顺序）

1. **后端引擎层**：
   * `NewApiEngine` 支持 `system` + 多轮 `messages[]` + `response_format`（兼容降级）+ 解析返回 `usage`（prompt / completion tokens）。
   * 抽象统一 JSON 提取与校验工具，记录 `rawResponse`、`durationMs`、`tokenUsage`。
2. **后端业务与持久层**：
   * 新增轻量化原曲元数据接口（如 `GET /v3/ai/metadata` 或调整 `/v3/ai/analyze` 仅在无 AI 调用时秒读规格、歌词与 DB 缓存）。
   * 重构 `AiPromptMatrixService`：`buildVersionBriefingPrompt()` 注入全量上下文与严格 JSON 契约；解析回写 `AiVersionPlanDTO` / `AiTrackPromptDTO`；追问 `refineProject()` 改为快照锚定 + 滑动窗口并真实回写修改；补充 `isFallback` 与 `promptUsed` 持久化。
3. **前端工作台**：
   * `aiStudioStore.open()` 改为 0-token 秒开（加载元数据 + 已有缓存/工程），不再自动烧分析 token。
   * `AiSongProfileCard` 移除强制分析阻塞（保留原曲规格、完整歌词、已有画像展示与可手动重分析入口）。
   * `AiPromptMatrixView` 增加「查看生成 Prompt / 原文」弹窗与「AI 生成 / 兜底模板」状态标记；`AiChatRefineDrawer` 增加「压缩上下文」与 Token 统计展示。
4. **验证回归**：
   * 补充 Java 服务层单测（JSON 解析、降级标记、滑动窗口裁剪）与 Vitest 前端组件测试；真机跑通单首歌（如《幸福的滋味》）从打开 → 生成 → 微调 → 落盘全流程。
