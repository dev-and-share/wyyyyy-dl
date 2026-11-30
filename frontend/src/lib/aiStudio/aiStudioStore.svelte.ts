import { aiStudioService } from './aiStudioService';
import type { AiChatMessage, AiProject, AiSongAnalysis, AiTrackPrompt, AiVersionPlan } from './aiStudioTypes';
import { showToast } from '../toast.svelte';

const DEFAULT_MODELS = ['YuE2-3B', 'MiniMax-Music3', 'ACE-Step-1.5'];
const DEFAULT_VERSIONS = ['V1_FIDELITY', 'V2_FUSION', 'V3_EMOTIONAL'];

class AiStudioStore {
  isOpen = $state(false);
  currentTrack = $state<{ id: string | number; name: string; artist: string } | null>(null);
  analysis = $state<AiSongAnalysis | null>(null);
  project = $state<AiProject | null>(null);

  // 当前主工作台查看的版本
  selectedVersion = $state<'V1_FIDELITY' | 'V2_FUSION' | 'V3_EMOTIONAL'>('V1_FIDELITY');

  // 模型与创意版本的勾选多选状态 (自由组合参数化)
  selectedModels = $state<string[]>([...DEFAULT_MODELS]);
  selectedVersions = $state<string[]>([...DEFAULT_VERSIONS]);

  engineType = $state<'LOCAL_AGY' | 'NEW_API'>('LOCAL_AGY');

  analyzing = $state(false);
  generating = $state(false);
  refining = $state(false);
  updatingModels = $state(false);
  refiningModelId = $state<string | null>(null);
  syncing = $state(false);
  error = $state<string | null>(null);

  // 实时推演中间状态 (Thinking / 进度流水)
  progressPhase = $state<string>('');
  progressSteps = $state<string[]>([]);
  elapsedSeconds = $state<number>(0);

  // 原曲提取实时进度与预览
  analysisPhase = $state<string>('');
  analysisSteps = $state<string[]>([]);
  analysisElapsedSeconds = $state<number>(0);
  analysisLyricPreview = $state<string>('');
  analysisPromptPreview = $state<string>('');

  chatMessages = $state<AiChatMessage[]>([]);

  // 是否存在正在进行中的后台 AI 任务 (分析 / 矩阵生成 / 追问微调 / 模型切换)
  hasActiveTask = $derived(
    this.analyzing || this.generating || this.refining || this.refiningModelId !== null || this.updatingModels
  );

  // 派生计划生成的总曲目数 M x N
  totalPlannedSongs = $derived(this.selectedModels.length * this.selectedVersions.length);

  // 派生当前选中版本的已选模型 prompts
  activePrompts = $derived.by<AiTrackPrompt[]>(() => {
    if (!this.project || !this.project.trackPrompts) return [];
    return this.project.trackPrompts.filter(p => p.versionLabel === this.selectedVersion);
  });

  // 派生当前选中版本的「独立歌词与编曲主方案」(优先读取 DB versionPlans，兼容旧数据兜底)
  activeVersionPlan = $derived.by<AiVersionPlan | null>(() => {
    if (!this.project) return null;
    const plan = this.project.versionPlans?.find(v => v.versionLabel === this.selectedVersion);
    if (plan) return plan;
    const prompts = this.activePrompts;
    if (prompts.length === 0) return null;
    return {
      id: `${this.project.id}_${this.selectedVersion.toLowerCase()}`,
      projectId: this.project.id,
      versionLabel: this.selectedVersion,
      planTitle: prompts[0].trackTitle,
      genre: this.project.genreCategory || '',
      bpm: this.analysis?.estimatedBpm || 104,
      musicalKey: this.analysis?.estimatedKey || 'G Major',
      arrangementNotes: '本版本共享主编曲与乐理企划（可通过右侧独立 AI Session 聊天微调并落盘 DB）',
      lyricsText: prompts[0].lyricsPlan,
      appliedModels: prompts.map(p => p.modelName)
    };
  });

  // 派生当前激活版本的追问会话记录 (支持每版本独立追问)
  currentVersionMessages = $derived.by<AiChatMessage[]>(() => {
    return this.chatMessages.filter(
      m => !m.versionLabel || m.versionLabel === 'ALL' || m.versionLabel === this.selectedVersion
    );
  });

  toggleModel(model: string) {
    if (this.selectedModels.includes(model)) {
      if (this.selectedModels.length <= 1) {
        showToast('至少需要保留 1 个模型', 'warning');
        return;
      }
      this.selectedModels = this.selectedModels.filter(m => m !== model);
    } else {
      this.selectedModels = [...this.selectedModels, model];
    }
  }

  toggleVersion(version: string) {
    if (this.selectedVersions.includes(version)) {
      if (this.selectedVersions.length <= 1) {
        showToast('至少需要保留 1 个创意版本', 'warning');
        return;
      }
      this.selectedVersions = this.selectedVersions.filter(v => v !== version);
      if (this.selectedVersion === version && this.selectedVersions.length > 0) {
        this.selectedVersion = this.selectedVersions[0] as 'V1_FIDELITY' | 'V2_FUSION' | 'V3_EMOTIONAL';
      }
    } else {
      this.selectedVersions = [...this.selectedVersions, version];
      this.selectedVersion = version as 'V1_FIDELITY' | 'V2_FUSION' | 'V3_EMOTIONAL';
    }
  }

  private resetWorkspaceDefaults() {
    this.analysis = null;
    this.project = null;
    this.error = null;
    this.selectedVersion = 'V1_FIDELITY';
    this.selectedModels = [...DEFAULT_MODELS];
    this.selectedVersions = [...DEFAULT_VERSIONS];
  }

  open(track: { id: string | number; name: string; artist: string }) {
    const incomingId = String(track.id);
    const currentId = this.currentTrack ? String(this.currentTrack.id) : null;
    const isSameSong = currentId !== null && currentId === incomingId;

    if (this.hasActiveTask) {
      if (isSameSong) {
        this.isOpen = true;
        return;
      }
      const activeName = this.currentTrack?.name || '上一首歌';
      showToast(
        `《${activeName}》的 AI 任务尚未完成（暂不支持多首并行），请等待完成后再试`,
        'warning',
        4500,
        { label: '查看当前任务', onClick: () => { this.isOpen = true; } }
      );
      return;
    }

    if (isSameSong && (this.analysis !== null || this.project !== null)) {
      this.isOpen = true;
      return;
    }

    this.isOpen = true;
    this.currentTrack = track;
    this.resetWorkspaceDefaults();

    this.chatMessages = [
      {
        id: 'init-msg',
        versionLabel: 'ALL',
        role: 'assistant',
        content: `欢迎来到 AI 音乐创作工坊！当前参考曲目：《${track.name}》- ${track.artist || '未知艺术家'}。\n已接入真实本地 agy 乐理分析引擎。可在左侧自由勾选模型与创意版本，支持定制 M × N 首母盘并随时追问。`
      }
    ];

    this.runAnalysis(incomingId, track.name, track.artist, false);
    this.restoreSavedProject(incomingId);
  }

  close() {
    this.isOpen = false;
  }

  reset() {
    this.isOpen = false;
    this.currentTrack = null;
    this.resetWorkspaceDefaults();
    this.engineType = 'LOCAL_AGY';
    this.analyzing = this.generating = this.refining = this.updatingModels = this.syncing = false;
    this.refiningModelId = null;
    this.progressPhase = this.analysisPhase = this.analysisLyricPreview = this.analysisPromptPreview = '';
    this.progressSteps = [];
    this.analysisSteps = [];
    this.elapsedSeconds = this.analysisElapsedSeconds = 0;
    this.chatMessages = [];
  }

  setEngine(engine: 'LOCAL_AGY' | 'NEW_API') {
    this.engineType = engine;
    showToast(`已切换推理引擎为: ${engine === 'LOCAL_AGY' ? '本地 agy Agent' : '网络 New API'}`, 'success');
  }

  async restoreSavedProject(songId: string) {
    try {
      if (typeof aiStudioService.getLatestProjectBySong !== 'function') return;
      const saved = await aiStudioService.getLatestProjectBySong(songId);
      if (saved && this.currentTrack && String(this.currentTrack.id) === songId) {
        this.project = saved;
        if (saved.trackPrompts && saved.trackPrompts.length > 0) {
          const models = Array.from(new Set(saved.trackPrompts.map(p => p.modelName)));
          const versions = Array.from(new Set(saved.trackPrompts.map(p => p.versionLabel)));
          if (models.length > 0) this.selectedModels = models;
          if (versions.length > 0) {
            this.selectedVersions = versions;
            if (!versions.includes(this.selectedVersion)) {
              this.selectedVersion = versions[0] as 'V1_FIDELITY' | 'V2_FUSION' | 'V3_EMOTIONAL';
            }
          }
        }
        if (saved.sessionHistories && saved.sessionHistories.length > 0) {
          const restoredMsgs: AiChatMessage[] = saved.sessionHistories.map(h => ({
            id: h.id,
            versionLabel: h.versionLabel || 'ALL',
            role: (h.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
            content: h.content,
            createdAt: h.createdAt
          }));
          this.chatMessages = [...this.chatMessages, ...restoredMsgs];
        }
        showToast('已从本地数据库恢复上次创作工程与对话记录', 'success');
      }
    } catch {
      // 静默忽略，不影响新工程创建
    }
  }

  async reAnalyze() {
    if (!this.currentTrack || this.hasActiveTask) return;
    await this.runAnalysis(String(this.currentTrack.id), this.currentTrack.name, this.currentTrack.artist, true);
    showToast('已重新提取原曲乐理与声学特征并更新数据库', 'success');
  }

  async retryFromScratch() {
    if (!this.currentTrack || this.hasActiveTask) return;
    const track = this.currentTrack;
    this.resetWorkspaceDefaults();
    this.chatMessages = [
      {
        id: `retry-init-${Date.now()}`,
        versionLabel: 'ALL',
        role: 'assistant',
        content: `🔄 已开启全新创作流程！正在重新调用真实 agy 引擎逆向解构《${track.name}》...`
      }
    ];
    await this.runAnalysis(String(track.id), track.name, track.artist, true);
  }

  async runAnalysis(songId: string, title?: string, artist?: string, forceRefresh: boolean = false) {
    if (this.analyzing) return;
    this.analyzing = true;
    this.error = null;
    this.analysisElapsedSeconds = 0;
    this.analysisPhase = '读取音频信息...';
    this.analysisSteps = ['⏳ 正在读取曲目规格与缓存...'];
    this.analysisLyricPreview = '';
    this.analysisPromptPreview = '';

    const taskId = `ana_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const secTimer = setInterval(() => {
      this.analysisElapsedSeconds += 1;
    }, 1000);
    const pollTimer = setInterval(async () => {
      try {
        if (typeof aiStudioService.getProgress !== 'function') return;
        const p = await aiStudioService.getProgress(taskId);
        if (p?.currentPhase) this.analysisPhase = p.currentPhase;
        if (Array.isArray(p?.steps) && p.steps.length > 0) this.analysisSteps = p.steps;
        if (p?.lyricPreview !== undefined) this.analysisLyricPreview = p.lyricPreview;
        if (p?.promptPreview !== undefined) this.analysisPromptPreview = p.promptPreview;
      } catch {
        // 轮询偶发失败静默忽略
      }
    }, 800);

    try {
      this.analysis = await aiStudioService.analyzeSong(songId, title, artist, this.engineType, forceRefresh, taskId);
      this.chatMessages.push({
        id: `analysis-${Date.now()}`,
        versionLabel: 'ALL',
        role: 'assistant',
        content: `🎯 原曲声学与乐理逆向解构完成！\n- 赛道: **${this.analysis.genre}**\n- 调性/速度: **${this.analysis.estimatedKey}** / **${this.analysis.estimatedBpm} BPM**\n- 情绪基调: ${this.analysis.mood}\n- 标志配器: ${this.analysis.instrumentation}\n随时点击【生成 Prompt 矩阵】启动创作！`
      });
    } catch (err: any) {
      this.error = err.message || '原曲特征解构失败';
      this.analysisSteps = [...this.analysisSteps, `✗ 失败: ${this.error}`];
      showToast(this.error || '解构失败', 'error');
    } finally {
      clearInterval(secTimer);
      clearInterval(pollTimer);
      this.analyzing = false;
    }
  }

  async generateMatrix() {
    if (!this.currentTrack || this.generating) return;
    this.generating = true;
    this.error = null;
    this.elapsedSeconds = 0;
    this.progressPhase = '正在连接后端并准备推演...';
    this.progressSteps = [`[准备] 已选中 ${this.selectedVersions.length} 个方案 × ${this.selectedModels.length} 个模型，正在提交任务...`];

    const taskId = `task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const count = this.totalPlannedSongs;

    const secTimer = setInterval(() => {
      this.elapsedSeconds += 1;
    }, 1000);

    const pollTimer = setInterval(async () => {
      try {
        if (typeof aiStudioService.getProgress !== 'function') return;
        const p = await aiStudioService.getProgress(taskId);
        if (p && p.currentPhase) this.progressPhase = p.currentPhase;
        if (p && Array.isArray(p.steps) && p.steps.length > 0) this.progressSteps = p.steps;
      } catch {
        // 轮询偶发失败静默忽略
      }
    }, 1200);

    try {
      this.chatMessages.push({
        id: `user-gen-${Date.now()}`,
        versionLabel: 'ALL',
        role: 'user',
        content: `启动生成类似歌曲：自由选择 ${this.selectedModels.length} 个模型 × ${this.selectedVersions.length} 个版本 = 共 ${count} 首曲目规划矩阵。`
      });

      const res = await aiStudioService.generateMatrix(
        String(this.currentTrack.id),
        this.currentTrack.name,
        this.currentTrack.artist,
        this.engineType,
        this.selectedModels,
        this.selectedVersions,
        taskId
      );
      this.project = res;
      if (res.versionPlans && res.versionPlans.length > 0) {
        const availableKeys = res.versionPlans.map(v => v.versionLabel);
        if (!availableKeys.includes(this.selectedVersion)) {
          this.selectedVersion = availableKeys[0] as 'V1_FIDELITY' | 'V2_FUSION' | 'V3_EMOTIONAL';
        }
      }

      this.chatMessages.push({
        id: `assistant-gen-${Date.now()}`,
        versionLabel: 'ALL',
        role: 'assistant',
        content: `🎉 ${count} 首曲目已规划完成并落盘本地！\n工程目录: \`${res.projectDir}\``
      });
      showToast(`${count} 首编曲方案规划完成！`, 'success');
    } catch (err: any) {
      this.error = err.message || '编曲方案生成失败';
      this.progressPhase = '生成失败';
      this.progressSteps = [...this.progressSteps, `✗ 错误: ${this.error}`];
      showToast(this.error || '生成失败', 'error');
    } finally {
      clearInterval(secTimer);
      clearInterval(pollTimer);
      this.generating = false;
    }
  }

  async sendRefine(instruction: string) {
    if (!this.project || !instruction.trim()) return;
    const text = instruction.trim();
    const currentVer = this.selectedVersion;
    this.refining = true;
    this.chatMessages.push({
      id: `refine-user-${Date.now()}`,
      versionLabel: currentVer,
      role: 'user',
      content: text
    });

    try {
      const updated = await aiStudioService.refineProject(this.project.id, currentVer, text, this.engineType);
      this.project = updated;

      // 展示 AI 真实的回复与思考过程
      const replyContent = updated.lastAssistantMessage || '已基于指令完成乐理与歌词深度调整，相关音轨已同步刷新。';
      this.chatMessages.push({
        id: `refine-resp-${Date.now()}`,
        versionLabel: currentVer,
        role: 'assistant',
        content: replyContent
      });
      showToast('调优完成，已同步更新音轨！', 'success');
    } catch (err: any) {
      showToast(err.message || '调优执行失败', 'error');
      this.chatMessages.push({
        id: `refine-err-${Date.now()}`,
        versionLabel: currentVer,
        role: 'assistant',
        content: `❌ 追问执行异常: ${err.message || '未知错误'}`
      });
    } finally {
      this.refining = false;
    }
  }

  async toggleActiveVersionModel(model: string) {
    if (!this.project || this.updatingModels) return;
    const currentPlan = this.activeVersionPlan;
    const currentModels = currentPlan?.appliedModels?.length
      ? [...currentPlan.appliedModels]
      : this.activePrompts.map(p => p.modelName);

    let nextModels: string[];
    if (currentModels.includes(model)) {
      if (currentModels.length <= 1) {
        showToast('当前编曲方案至少需要保留 1 个渲染模型', 'warning');
        return;
      }
      nextModels = currentModels.filter(m => m !== model);
    } else {
      nextModels = [...currentModels, model];
    }

    this.updatingModels = true;
    try {
      const updated = await aiStudioService.updateVersionModels(this.project.id, this.selectedVersion, nextModels);
      this.project = updated;
      showToast(`已将本套歌词编曲应用至 ${nextModels.length} 个模型`, 'success');
    } catch (err: any) {
      showToast(err.message || '切换应用模型失败', 'error');
    } finally {
      this.updatingModels = false;
    }
  }

  async refineModel(trackPromptId: string, instruction: string) {
    if (!this.project || !instruction.trim() || this.refiningModelId) return;
    this.refiningModelId = trackPromptId;
    try {
      const updated = await aiStudioService.refineModelPrompt(
        this.project.id,
        trackPromptId,
        instruction.trim(),
        this.engineType
      );
      this.project = updated;
      showToast(updated.lastAssistantMessage || '模型专属微调完成！', 'success');
    } catch (err: any) {
      showToast(err.message || '模型微调失败', 'error');
    } finally {
      this.refiningModelId = null;
    }
  }

  async syncAssets() {
    if (!this.project) return;
    this.syncing = true;
    try {
      const assets = await aiStudioService.syncAssets(this.project.id);
      this.project.renderedAssets = assets;
      if (assets.length >= (this.project.trackPrompts?.length || 9)) {
        this.project.status = 'COMPLETED';
      }
      showToast(`扫描同步完成，发现 ${assets.length} 首已渲染母盘`, 'success');
    } catch (err: any) {
      showToast(err.message || '扫描同步失败', 'error');
    } finally {
      this.syncing = false;
    }
  }

  async syncAllProjects() {
    this.syncing = true;
    try {
      const res = await aiStudioService.syncAllProjects();
      showToast(`全量扫描完成！已扫 ${res.scannedProjects} 工程，新同步 ${res.totalSyncedAssets} 首母盘`, 'success');
    } catch (err: any) {
      showToast(err.message || '全量扫描失败', 'error');
    } finally {
      this.syncing = false;
    }
  }

  async queueForGpu() {
    if (!this.project) return;
    try {
      const updated = await aiStudioService.queueProjectForGpu(this.project.id);
      this.project = updated;
      showToast('已加入 GPU 批量生产等待队列并落盘 DB！', 'success');
    } catch (err: any) {
      showToast(err.message || '加入队列失败', 'error');
    }
  }
}

export const aiStudioStore = new AiStudioStore();
