import { describe, it, expect, vi, beforeEach } from 'vitest';
import { aiStudioStore } from './aiStudioStore.svelte';
import { aiStudioService } from './aiStudioService';
import * as toastModule from '../toast.svelte';

describe('AI Studio Store Contracts (Svelte 5 Runes)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    aiStudioStore.reset();
  });

  it('initializes in closed state with LOCAL_AGY engine by default', () => {
    expect(aiStudioStore.isOpen).toBe(false);
    expect(aiStudioStore.engineType).toBe('LOCAL_AGY');
    expect(aiStudioStore.selectedVersion).toBe('V1_FIDELITY');
  });

  it('correctly handles backend ApiResponse with code 000000 string', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: '000000',
        msg: '分析完成',
        data: {
          refSongId: '186016',
          title: '晴天',
          artist: '周杰伦',
          genre: '03_mandopop_emotional_ballad'
        }
      })
    });
    vi.stubGlobal('fetch', mockFetch);

    const res = await aiStudioService.analyzeSong('186016', '晴天', '周杰伦');
    expect(res.title).toBe('晴天');
    expect(res.genre).toBe('03_mandopop_emotional_ballad');
    vi.unstubAllGlobals();
  });

  it('opens for a given track and initiates auto-analysis', async () => {
    const mockAnalysis = {
      refSongId: '12345',
      title: '夜曲',
      artist: '周杰伦',
      album: '十一月的萧邦',
      duration: 226,
      format: 'flac',
      bitrate: 980,
      sampleRate: 44100,
      genre: '03_mandopop_emotional_ballad',
      lyric: '为你弹奏肖邦的夜曲，纪念我死去的爱情...',
      mood: '伤感古典流行',
      instrumentation: '钢琴、古典弦乐',
      estimatedBpm: 72,
      estimatedKey: 'C minor',
      analysisSummary: '原曲分析摘要'
    };

    const spyAnalyze = vi.spyOn(aiStudioService, 'analyzeSong').mockResolvedValue(mockAnalysis);

    aiStudioStore.open({ id: 12345, name: '夜曲', artist: '周杰伦' });

    expect(aiStudioStore.isOpen).toBe(true);
    expect(aiStudioStore.currentTrack?.name).toBe('夜曲');
    expect(spyAnalyze).toHaveBeenCalledWith('12345', '夜曲', '周杰伦', 'LOCAL_AGY', false, expect.any(String));

    // 等待异步分析完成
    await vi.waitFor(() => expect(aiStudioStore.analyzing).toBe(false));
    expect(aiStudioStore.analysis).toEqual(mockAnalysis);
    expect(aiStudioStore.chatMessages.length).toBeGreaterThanOrEqual(2);
  });

  it('allows toggling between LOCAL_AGY and NEW_API engine', () => {
    aiStudioStore.setEngine('NEW_API');
    expect(aiStudioStore.engineType).toBe('NEW_API');

    aiStudioStore.setEngine('LOCAL_AGY');
    expect(aiStudioStore.engineType).toBe('LOCAL_AGY');
  });

  it('supports dynamic model and version combination', () => {
    aiStudioStore.open({ id: 1, name: '晴天', artist: '周杰伦' });
    expect(aiStudioStore.totalPlannedSongs).toBe(9);

    aiStudioStore.toggleModel('ACE-Step-1.5');
    expect(aiStudioStore.selectedModels.length).toBe(2);
    expect(aiStudioStore.totalPlannedSongs).toBe(6);

    aiStudioStore.toggleVersion('V3_EMOTIONAL');
    expect(aiStudioStore.selectedVersions.length).toBe(2);
    expect(aiStudioStore.totalPlannedSongs).toBe(4);
  });

  it('generates 3x3=9 prompt matrix and organizes active prompts by selected version', async () => {
    const mockProject = {
      id: 'aip_20261124_001',
      refSongId: '12345',
      refSongTitle: '夜曲',
      refArtist: '周杰伦',
      genreCategory: '03_mandopop_emotional_ballad',
      projectDir: '/mock/path/__AI__/projects/aip_20261124_001',
      status: 'PROMPT_READY',
      createdAt: '2026-11-24 12:00:00',
      updatedAt: '2026-11-24 12:00:00',
      trackPrompts: [
        {
          id: 'p1',
          projectId: 'aip_20261124_001',
          versionLabel: 'V1_FIDELITY',
          modelName: 'YuE2-3B',
          trackTitle: '夜曲 · 经典升华',
          promptContent: 'Style: Nocturne classical...',
          lyricsPlan: '[Movement 1]...',
          modelParamsJson: '{}'
        },
        {
          id: 'p2',
          projectId: 'aip_20261124_001',
          versionLabel: 'V1_FIDELITY',
          modelName: 'MiniMax-Music3',
          trackTitle: '夜曲 · 经典升华',
          promptContent: 'Prompt: Studio vocal...',
          lyricsPlan: '[intro]...',
          modelParamsJson: '{}'
        },
        {
          id: 'p3',
          projectId: 'aip_20261124_001',
          versionLabel: 'V1_FIDELITY',
          modelName: 'ACE-Step-1.5',
          trackTitle: '夜曲 · 经典升华',
          promptContent: '[Global Metadata]...',
          lyricsPlan: '[Intro]...',
          modelParamsJson: '{}'
        },
        {
          id: 'p4',
          projectId: 'aip_20261124_001',
          versionLabel: 'V2_FUSION',
          modelName: 'YuE2-3B',
          trackTitle: '夜曲 · 跨界裂变',
          promptContent: 'Style: Crossover...',
          lyricsPlan: '[Movement 1]...',
          modelParamsJson: '{}'
        }
      ]
    };

    vi.spyOn(aiStudioService, 'generateMatrix').mockResolvedValue(mockProject);
    aiStudioStore.open({ id: 12345, name: '夜曲', artist: '周杰伦' });

    await aiStudioStore.generateMatrix();

    expect(aiStudioStore.project?.id).toBe('aip_20261124_001');
    expect(aiStudioStore.activePrompts.length).toBe(3);

    // 切换至 V2_FUSION
    aiStudioStore.selectedVersion = 'V2_FUSION';
    expect(aiStudioStore.activePrompts.length).toBe(1);
    expect(aiStudioStore.activePrompts[0].trackTitle).toBe('夜曲 · 跨界裂变');
  });

  it('supports multi-turn refine and updates project history', async () => {
    const mockProject = {
      id: 'aip_test_001',
      refSongId: '1',
      refSongTitle: '晴天',
      refArtist: '周杰伦',
      genreCategory: 'pop',
      projectDir: '/mock/path',
      status: 'PROMPT_READY',
      createdAt: '2026-11-24',
      updatedAt: '2026-11-24'
    };

    aiStudioStore.open({ id: 1, name: '晴天', artist: '周杰伦' });
    aiStudioStore.project = mockProject;

    const spyRefine = vi.spyOn(aiStudioService, 'refineProject').mockResolvedValue({
      ...mockProject,
      status: 'PROMPT_READY'
    });

    await aiStudioStore.sendRefine('歌词的高潮部分需要更多雨声与雷鸣意象');

    expect(spyRefine).toHaveBeenCalledWith('aip_test_001', 'V1_FIDELITY', '歌词的高潮部分需要更多雨声与雷鸣意象', 'LOCAL_AGY');
    const userMsg = aiStudioStore.chatMessages.find(m => m.content === '歌词的高潮部分需要更多雨声与雷鸣意象');
    expect(userMsg).toBeDefined();
    expect(userMsg?.role).toBe('user');
  });

  it('scans and syncs rendered assets and marks project as completed', async () => {
    const mockAssets = Array.from({ length: 9 }).map((_, i) => ({
      id: `asset_${i}`,
      projectId: 'aip_001',
      trackPromptId: `track_${i}`,
      audioPath: `/mock/renders/track_${i}.mp3`,
      audioDurationSeconds: 60.0,
      sampleRate: 48000,
      bitrate: 320,
      spectralEntropy: 6.9,
      rmsStd: 0.08,
      qaPassed: 1
    }));

    aiStudioStore.project = {
      id: 'aip_001',
      refSongId: '1',
      refSongTitle: '晴天',
      refArtist: '周杰伦',
      genreCategory: 'pop',
      projectDir: '/mock/path',
      status: 'OFFLINE_RENDERING',
      createdAt: '2026-11-24',
      updatedAt: '2026-11-24',
      renderedAssets: []
    };

    vi.spyOn(aiStudioService, 'syncAssets').mockResolvedValue(mockAssets);

    await aiStudioStore.syncAssets();

    expect(aiStudioStore.project.renderedAssets?.length).toBe(9);
    expect(aiStudioStore.project.status).toBe('COMPLETED');
  });

  it('continues existing task without duplicate request when reopening the same song while analyzing', async () => {
    let resolveAnalyze!: (value: any) => void;
    const pendingPromise = new Promise(resolve => {
      resolveAnalyze = resolve;
    });
    const spyAnalyze = vi.spyOn(aiStudioService, 'analyzeSong').mockReturnValue(pendingPromise as any);

    aiStudioStore.open({ id: 186016, name: '晴天', artist: '周杰伦' });
    expect(aiStudioStore.isOpen).toBe(true);
    expect(aiStudioStore.analyzing).toBe(true);
    expect(spyAnalyze).toHaveBeenCalledTimes(1);

    // 模拟点击“收起”面板，后台继续分析
    aiStudioStore.close();
    expect(aiStudioStore.isOpen).toBe(false);
    expect(aiStudioStore.analyzing).toBe(true);

    // 再次点开同一首歌：应直接恢复界面并继续当前任务，不发起新请求
    aiStudioStore.open({ id: 186016, name: '晴天', artist: '周杰伦' });
    expect(aiStudioStore.isOpen).toBe(true);
    expect(spyAnalyze).toHaveBeenCalledTimes(1);

    resolveAnalyze({
      refSongId: '186016',
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      duration: 269,
      format: 'mp3',
      bitrate: 320,
      sampleRate: 44100,
      genre: 'pop',
      lyric: '',
      mood: '怀旧',
      instrumentation: '木吉他',
      estimatedBpm: 104,
      estimatedKey: 'G Major',
      analysisSummary: '完成'
    });
    await vi.waitFor(() => expect(aiStudioStore.analyzing).toBe(false));
  });

  it('preserves completed analysis when reopening the same song after background completion', async () => {
    const mockAnalysis = {
      refSongId: '186016',
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      duration: 269,
      format: 'mp3',
      bitrate: 320,
      sampleRate: 44100,
      genre: 'pop',
      lyric: '',
      mood: '怀旧',
      instrumentation: '木吉他',
      estimatedBpm: 104,
      estimatedKey: 'G Major',
      analysisSummary: '完成'
    };
    const spyAnalyze = vi.spyOn(aiStudioService, 'analyzeSong').mockResolvedValue(mockAnalysis);

    aiStudioStore.open({ id: 186016, name: '晴天', artist: '周杰伦' });
    aiStudioStore.close();
    await vi.waitFor(() => expect(aiStudioStore.analyzing).toBe(false));
    expect(aiStudioStore.analysis).toEqual(mockAnalysis);

    aiStudioStore.open({ id: 186016, name: '晴天', artist: '周杰伦' });
    expect(aiStudioStore.isOpen).toBe(true);
    expect(aiStudioStore.analysis).toEqual(mockAnalysis);
    expect(spyAnalyze).toHaveBeenCalledTimes(1);
  });

  it('blocks opening a different song and shows warning toast while a task is in progress', () => {
    const pendingPromise = new Promise(() => {});
    const spyAnalyze = vi.spyOn(aiStudioService, 'analyzeSong').mockReturnValue(pendingPromise as any);
    const spyToast = vi.spyOn(toastModule, 'showToast');

    aiStudioStore.open({ id: 186016, name: '晴天', artist: '周杰伦' });
    aiStudioStore.close();
    expect(aiStudioStore.analyzing).toBe(true);

    aiStudioStore.open({ id: 12345, name: '夜曲', artist: '周杰伦' });

    expect(aiStudioStore.isOpen).toBe(false);
    expect(aiStudioStore.currentTrack?.id).toBe(186016);
    expect(spyAnalyze).toHaveBeenCalledTimes(1);
    expect(spyToast).toHaveBeenCalledWith(
      expect.stringContaining('《晴天》的 AI 任务尚未完成（暂不支持多首并行）'),
      'warning',
      4500,
      expect.objectContaining({ label: '查看当前任务' })
    );
  });
});
