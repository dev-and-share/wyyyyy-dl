import { describe, it, expect, vi, beforeEach } from 'vitest';
import { audioVisualizer, AudioVisualizerEngine } from './audioVisualizer.svelte';
import { platform } from '../platform';

describe('AudioVisualizerEngine', () => {
  beforeEach(() => {
    audioVisualizer.stop();
  });

  it('initializes with 10 bands at zero energy', () => {
    expect(audioVisualizer.bands).toHaveLength(10);
    expect(audioVisualizer.bands.every((b) => b === 0)).toBe(true);
    expect(audioVisualizer.vuLevel).toBe(0);
    expect(audioVisualizer.bassEnergy).toBe(0);
  });

  it('safely handles attach with null or non-audio elements without throwing', () => {
    expect(() => audioVisualizer.attach(null)).not.toThrow();
  });

  it('does NOT create MediaElementSourceNode if platform.canUseAudioProcessing is false (iOS guard)', () => {
    const audioEl = document.createElement('audio');
    const mockCtx = vi.fn();
    (window as any).AudioContext = mockCtx;

    // Simulate iOS where isIOS is true or canUseAudioProcessing is false
    const origCanUse = platform.canUseAudioProcessing;
    const origIsIOS = platform.isIOS;
    (platform as any).canUseAudioProcessing = false;
    (platform as any).isIOS = true;

    audioVisualizer.attach(audioEl);
    expect(mockCtx).not.toHaveBeenCalled();

    (platform as any).canUseAudioProcessing = origCanUse;
    (platform as any).isIOS = origIsIOS;
  });

  it('starts and stops gracefully without throwing errors in test environment', () => {
    expect(() => audioVisualizer.start()).not.toThrow();
    expect(() => audioVisualizer.stop()).not.toThrow();
  });

  it('updates all 10 bands dynamically with non-zero high frequency energy (preventing dead right bands)', () => {
    audioVisualizer.start();
    // In node/test environment without real WebAudio AnalyserNode, fallbackTick runs
    expect(audioVisualizer.bands).toHaveLength(10);
    // Band 8 and Band 9 should have active energy (> 0.05)
    expect(audioVisualizer.bands[8]).toBeGreaterThan(0.05);
    expect(audioVisualizer.bands[9]).toBeGreaterThan(0.05);
    // All bands should remain within [0, 1] range without overflowing
    expect(audioVisualizer.bands.every((b) => b >= 0 && b <= 1)).toBe(true);
    audioVisualizer.stop();
  });

  it('skips AudioContext creation and rAF loop when playback is active with zero consumers', () => {
    const engine = new AudioVisualizerEngine();
    const audioEl = document.createElement('audio');
    const mockConnect = vi.fn();
    const mockAnalyser = {
      fftSize: 0,
      smoothingTimeConstant: 0,
      minDecibels: 0,
      maxDecibels: 0,
      frequencyBinCount: 256,
      connect: mockConnect,
      getByteFrequencyData: vi.fn()
    };
    const mockSource = { connect: mockConnect };
    const mockCtxInstance = {
      state: 'running',
      destination: {},
      resume: vi.fn().mockResolvedValue(undefined),
      createAnalyser: vi.fn().mockReturnValue(mockAnalyser),
      createMediaElementSource: vi.fn().mockReturnValue(mockSource)
    };
    const MockAudioCtx = vi.fn().mockImplementation(function () {
      return mockCtxInstance;
    });
    const prevAudioCtx = (window as any).AudioContext;
    (window as any).AudioContext = MockAudioCtx;

    try {
      engine.attach(audioEl);
      engine.setPlaybackActive(true);

      // 无频谱消费者（例如经典黑胶皮肤）时，不初始化 AudioContext 且不启动采样循环
      expect(engine.activeConsumerCount).toBe(0);
      expect(engine.running).toBe(false);
      expect(MockAudioCtx).not.toHaveBeenCalled();

      // 挂载第一个消费者时，立刻接通管线并启动采样
      const release1 = engine.acquire();
      expect(engine.activeConsumerCount).toBe(1);
      expect(engine.running).toBe(true);
      expect(MockAudioCtx).toHaveBeenCalledTimes(1);
      expect(mockCtxInstance.createMediaElementSource).toHaveBeenCalledWith(audioEl);

      // 第二个消费者挂载并释放第一个时，依然保持运行；重复释放具备幂等性
      const release2 = engine.acquire();
      expect(engine.activeConsumerCount).toBe(2);
      release1();
      release1();
      expect(engine.activeConsumerCount).toBe(1);
      expect(engine.running).toBe(true);

      // 最后一个消费者卸载后立刻停止采样
      release2();
      expect(engine.activeConsumerCount).toBe(0);
      expect(engine.running).toBe(false);
    } finally {
      engine.stop();
      (window as any).AudioContext = prevAudioCtx;
    }
  });
});
