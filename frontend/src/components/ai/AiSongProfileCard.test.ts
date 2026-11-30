import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import AiSongProfileCard from './AiSongProfileCard.svelte';
import { aiStudioStore } from '../../lib/aiStudio/aiStudioStore.svelte';

describe('AiSongProfileCard Component Tests', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    aiStudioStore.close();
    aiStudioStore.open({ id: 186016, name: '晴天', artist: '周杰伦' });
    // 重置提取进度状态，避免测试间污染
    aiStudioStore.analyzing = false;
    aiStudioStore.analysisPhase = '';
    aiStudioStore.analysisSteps = [];
    aiStudioStore.analysisElapsedSeconds = 0;
    aiStudioStore.analysisLyricPreview = '';
    aiStudioStore.analysisPromptPreview = '';
  });

  it('renders default 3x3=9 configuration', () => {
    const { getByText } = render(AiSongProfileCard);

    expect(getByText('推理引擎')).toBeDefined();
    expect(getByText(/生成编曲方案 \(9\)/)).toBeDefined();
  });

  it('switches engine type on button click', async () => {
    const { getByText } = render(AiSongProfileCard);

    const netApiBtn = getByText('New API');
    await fireEvent.click(netApiBtn);
    expect(aiStudioStore.engineType).toBe('NEW_API');

    const agyBtn = getByText('本地 agy');
    await fireEvent.click(agyBtn);
    expect(aiStudioStore.engineType).toBe('LOCAL_AGY');
  });

  it('toggles model selection and updates planned song count calculation', async () => {
    const { getByText } = render(AiSongProfileCard);

    // Toggle off ACE-Step 1.5 -> from 3 to 2 models
    const aceBtn = getByText('ACE-Step 1.5');
    await fireEvent.click(aceBtn);

    expect(aiStudioStore.selectedModels).toEqual(['YuE2-3B', 'MiniMax-Music3']);
    expect(aiStudioStore.totalPlannedSongs).toBe(6);
    expect(getByText(/生成编曲方案 \(6\)/)).toBeDefined();

    // Toggle off V3_EMOTIONAL -> from 3 to 2 versions
    const v3Btn = getByText('方案3 · 情绪');
    await fireEvent.click(v3Btn);

    expect(aiStudioStore.selectedVersions).toEqual(['V1_FIDELITY', 'V2_FUSION']);
    expect(aiStudioStore.totalPlannedSongs).toBe(4);
    expect(getByText(/生成编曲方案 \(4\)/)).toBeDefined();
  });

  it('renders acoustic & music theory analysis details when present', () => {
    aiStudioStore.analysis = {
      refSongId: '186016',
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      duration: 269,
      format: 'mp3',
      bitrate: 320,
      sampleRate: 44100,
      genre: '03_campus_nostalgia_ballad',
      lyric: '故事的小黄花 从出生那年就飘着...',
      mood: '校园初恋、遗憾怀旧、轻快律动',
      instrumentation: '原声木吉他扫弦、低保真失真电吉他、架子鼓',
      estimatedBpm: 104,
      estimatedKey: 'G Major',
      analysisSummary: '经典校园民谣摇滚'
    };
    aiStudioStore.analyzing = false;

    const { getByText } = render(AiSongProfileCard);

    expect(getByText('03_campus_nostalgia_ballad')).toBeDefined();
    expect(getByText('G Major · 104 BPM')).toBeDefined();
    expect(getByText('MP3 · 320k · 44100Hz')).toBeDefined();
    expect(getByText(/原声木吉他扫弦/)).toBeDefined();
    expect(getByText(/校园初恋、遗憾怀旧、轻快律动/)).toBeDefined();
  });

  it('triggers reAnalyze when 重新提取 button is clicked', async () => {
    const spyReAnalyze = vi.spyOn(aiStudioStore, 'reAnalyze').mockResolvedValue();
    aiStudioStore.analysis = {
      refSongId: '186016',
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      duration: 269,
      format: 'mp3',
      bitrate: 320,
      sampleRate: 44100,
      genre: '03_campus_nostalgia_ballad',
      lyric: '',
      mood: '轻快',
      instrumentation: '木吉他',
      estimatedBpm: 104,
      estimatedKey: 'G Major',
      analysisSummary: '摘要'
    };
    aiStudioStore.analyzing = false;

    const { getByText } = render(AiSongProfileCard);
    await fireEvent.click(getByText('重新提取'));
    expect(spyReAnalyze).toHaveBeenCalledTimes(1);
  });

  it('opens detail modal when 详情 button is clicked and switches tabs', async () => {
    aiStudioStore.analysis = {
      refSongId: '186016',
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      duration: 269,
      format: 'mp3',
      bitrate: 320,
      sampleRate: 44100,
      genre: '03_campus_nostalgia_ballad',
      lyric: '故事的小黄花 从出生那年就飘着',
      mood: '轻快',
      instrumentation: '木吉他',
      estimatedBpm: 104,
      estimatedKey: 'G Major',
      analysisSummary: '完整乐理解构报告正文',
      promptUsed: '实际发给 agy 的 Prompt 原文'
    };
    aiStudioStore.analyzing = false;

    const { getByText } = render(AiSongProfileCard);
    await fireEvent.click(getByText('详情'));

    expect(getByText('解析细节')).toBeDefined();
    expect(getByText('实际发给 agy 的 Prompt 原文')).toBeDefined();

    await fireEvent.click(getByText('传入歌词'));
    expect(getByText('故事的小黄花 从出生那年就飘着')).toBeDefined();

    await fireEvent.click(getByText('完整报告'));
    expect(getByText('完整乐理解构报告正文')).toBeDefined();
  });

  it('shows progress panel with phase and steps when analyzing is true', () => {
    aiStudioStore.analyzing = true;
    aiStudioStore.analysis = null;
    aiStudioStore.analysisPhase = '调用 Agent 分析中...';
    aiStudioStore.analysisSteps = ['⏳ 正在读取曲目规格与缓存...', '[1/3] 读取规格完成'];
    aiStudioStore.analysisElapsedSeconds = 5;

    const { getByText } = render(AiSongProfileCard);
    expect(getByText('调用 Agent 分析中...')).toBeDefined();
    expect(getByText('⏳ 正在读取曲目规格与缓存...')).toBeDefined();
    expect(getByText('[1/3] 读取规格完成')).toBeDefined();
    expect(getByText('5s')).toBeDefined();
  });

  it('shows fallback 提取中... when analyzing with no phase yet', () => {
    aiStudioStore.analyzing = true;
    aiStudioStore.analysis = null;
    aiStudioStore.analysisPhase = '';
    aiStudioStore.analysisSteps = [];
    aiStudioStore.analysisElapsedSeconds = 0;

    const { getByText } = render(AiSongProfileCard);
    expect(getByText('提取中...')).toBeDefined();
  });

  it('triggers generateMatrix on button click', async () => {
    const spyGenerate = vi.spyOn(aiStudioStore, 'generateMatrix').mockResolvedValue();

    const { getByText } = render(AiSongProfileCard);
    const generateBtn = getByText(/生成编曲方案 \(9\)/);
    await fireEvent.click(generateBtn);

    expect(spyGenerate).toHaveBeenCalledTimes(1);
  });
});
