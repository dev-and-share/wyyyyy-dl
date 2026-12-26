import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getSilentWavUrl } from 'pwa-audio-player';
import * as platformModule from '../../platform';
import { playerStore } from '../playerStore.svelte';
import { api } from '../../api';
import { setPlaybackEngineMode, playbackEngineConfig } from '../engineConfig.svelte';
import { createPlaybackEngine, type PlaybackEngineHost } from './index';
import {
  createLocalF3Keeper,
  createAudioClockHealer,
  createDisconnectClassifier
} from './sharedHelpers';
import type { Track } from '../../types';

vi.mock('../../api', () => ({
  api: {
    songV1: vi.fn().mockResolvedValue({ code: '000000', data: { url: 'https://cdn.example/song-exhigh.mp3' } }),
    downloadSingle: vi.fn().mockResolvedValue({ code: '000000', data: {} }),
    scrobble: vi.fn().mockResolvedValue({ code: '000000', data: true })
  }
}));

function makeHost(audioEl: HTMLAudioElement) {
  let pendingSeek: number | null = null;
  const host: PlaybackEngineHost = {
    getAudioEl: () => audioEl,
    getPendingSeekTime: () => pendingSeek,
    setPendingSeekTime: (t) => { pendingSeek = t; },
    applyPendingSeek: vi.fn(),
    syncLyricMetadata: vi.fn(),
    bindMediaSessionHandlers: vi.fn(),
    checkRestrictedAudio: vi.fn().mockResolvedValue(undefined),
    handleSleepTimerTrigger: vi.fn()
  };
  return host;
}

describe('Isolated Playback Core Engines', () => {
  let audioEl: HTMLAudioElement;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    playerStore.clearQueue();
    // @ts-ignore
    platformModule.platform.isIOS = true;
    audioEl = document.createElement('audio');
    Object.defineProperty(audioEl, 'paused', { value: true, writable: true, configurable: true });
    Object.defineProperty(audioEl, 'currentTime', { value: 42, writable: true, configurable: true });
    Object.defineProperty(audioEl, 'duration', { value: 200, writable: true, configurable: true });
    Object.defineProperty(audioEl, 'readyState', { value: 4, writable: true, configurable: true });
    audioEl.play = vi.fn().mockResolvedValue(undefined);
    audioEl.pause = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
    setPlaybackEngineMode('legacy-f3');
    vi.restoreAllMocks();
  });

  it('persists engine mode changes and dispatches wyy:engine-mode-changed', () => {
    const spy = vi.fn();
    window.addEventListener('wyy:engine-mode-changed', spy);
    setPlaybackEngineMode('native-cache');
    expect(playbackEngineConfig.mode).toBe('native-cache');
    expect(localStorage.getItem('wyy_playback_engine_mode')).toBe('native-cache');
    expect(spy).toHaveBeenCalledTimes(1);
    window.removeEventListener('wyy:engine-mode-changed', spy);
  });

  it('createLocalF3Keeper protects cached song blob: URLs (only excludes silent WAV URL)', async () => {
    const keeper = createLocalF3Keeper(() => audioEl);
    const track: Track = { id: 1, name: 'Cached Song', artist: 'Artist' };
    const cachedBlobUrl = 'blob:http://localhost/cached-song-1';
    audioEl.src = cachedBlobUrl;

    const handled = keeper.handlePause(track, 42, 200, cachedBlobUrl);
    expect(handled).toBe(true);
    expect(keeper.isHolding()).toBe(true);
    expect(audioEl.src).toBe(getSilentWavUrl());

    // Rejects takeover when already pointing to silent WAV URL
    keeper.reset(audioEl);
    audioEl.src = getSilentWavUrl();
    expect(keeper.handlePause(track, 1, 2, audioEl.src)).toBe(false);
  });

  it('createDisconnectClassifier keeps paused on BT disconnect (0-dB probe resolves) and recovers on genuine OS interruption', async () => {
    vi.useFakeTimers();
    const classifier = createDisconnectClassifier();
    classifier.mount();

    // Case A: BT disconnect -> 0-dB silent probe resolves immediately
    audioEl.play = vi.fn().mockResolvedValue(undefined);
    const onBt = vi.fn();
    const onInt = vi.fn();
    const onEnd = vi.fn();
    classifier.classifyUnexpectedPause(audioEl, 'https://cdn.example/song.mp3', 50, {
      onBluetoothDisconnect: onBt,
      onSystemInterruption: onInt,
      onInterruptionEnded: onEnd
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(onBt).toHaveBeenCalledTimes(1);
    expect(onInt).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();

    // Case B: Genuine call/Siri interruption -> probe rejects NotAllowedError, then later resolves
    let interrupted = true;
    audioEl.play = vi.fn().mockImplementation(() =>
      interrupted
        ? Promise.reject(Object.assign(new Error('interrupted'), { name: 'NotAllowedError' }))
        : Promise.resolve()
    );
    const onBt2 = vi.fn();
    const onInt2 = vi.fn();
    const onEnd2 = vi.fn();
    classifier.classifyUnexpectedPause(audioEl, 'https://cdn.example/song.mp3', 88, {
      onBluetoothDisconnect: onBt2,
      onSystemInterruption: onInt2,
      onInterruptionEnded: onEnd2
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(onInt2).toHaveBeenCalledTimes(1);
    expect(onBt2).not.toHaveBeenCalled();

    interrupted = false;
    await vi.advanceTimersByTimeAsync(1300);
    expect(onEnd2).toHaveBeenCalledWith('https://cdn.example/song.mp3', 88);

    classifier.destroy();
  });

  it('createAudioClockHealer triggers hot reload when currentTime stalls >= 3.5s mid-song', async () => {
    vi.useFakeTimers();
    const healer = createAudioClockHealer({ freezeThresholdMs: 3500, pollIntervalMs: 500 });
    Object.defineProperty(audioEl, 'paused', { value: false, writable: true, configurable: true });
    Object.defineProperty(audioEl, 'currentTime', { value: 65, writable: true, configurable: true });
    const onFreeze = vi.fn();

    healer.startMidSongMonitor(() => ({ audioEl, active: true, trackKey: '1:0' }), onFreeze);
    await vi.advanceTimersByTimeAsync(4500);
    expect(onFreeze).toHaveBeenCalledWith(65);
    healer.stop();
  });

  it('all 4 engines preserve syncLyricMetadata on timeupdate and seeked', () => {
    const modes = ['native-cache', 'os-direct', 'clean-a2dp', 'legacy-f3'] as const;
    for (const mode of modes) {
      const host = makeHost(audioEl);
      const engine = createPlaybackEngine(mode, host);
      engine.mount();
      engine.onAudioTimeUpdate({ currentTarget: audioEl } as unknown as Event);
      engine.onAudioSeeked({ currentTarget: audioEl } as unknown as Event);
      expect(host.syncLyricMetadata).toHaveBeenCalledWith(42);
      expect(host.syncLyricMetadata).toHaveBeenCalledWith(42, true);
      engine.destroy();
    }
  });

  it('os-direct resolves online uncached tracks with exhigh and never auto-plays on OS onpause', async () => {
    vi.useFakeTimers();
    const host = makeHost(audioEl);
    const engine = createPlaybackEngine('os-direct', host);
    engine.mount();

    const tr: Track = { id: 901, name: 'Online', artist: 'A', isLocal: false };
    playerStore.setQueue([tr], 0);
    await engine.ensurePlay(true);
    expect(api.songV1).toHaveBeenCalledWith('901', 'exhigh', 'Online', 'A');

    // Simulate OS pause (e.g. exiting car)
    (audioEl.play as any).mockClear();
    playerStore.playing = true;
    engine.onAudioPause();
    await vi.advanceTimersByTimeAsync(35000);
    expect(playerStore.playing).toBe(false);
    expect(audioEl.play).not.toHaveBeenCalled();
    engine.destroy();
  });

  it('clean-a2dp never uses silent WAV, never auto-plays on OS pause, and hot-rebinds src after >=2.5s pause', async () => {
    vi.useFakeTimers();
    const host = makeHost(audioEl);
    const engine = createPlaybackEngine('clean-a2dp', host);
    engine.mount();

    const tr: Track = { id: 902, name: 'Car Song', artist: 'B', url: 'https://cdn.example/902.mp3', isLocal: false };
    playerStore.setQueue([tr], 0);
    await engine.ensurePlay(true);
    expect(audioEl.src).not.toBe(getSilentWavUrl());

    // Pause -> must NOT swap to silent WAV
    Object.defineProperty(audioEl, 'paused', { value: true, writable: true, configurable: true });
    engine.pauseAudio();
    expect(audioEl.src).toContain('902.mp3');
    expect(audioEl.src).not.toBe(getSilentWavUrl());

    // Wait >= 2.5s and track src setter to prove hot-rebind occurs
    let srcAssigned = 0;
    let internalSrc = audioEl.src;
    Object.defineProperty(audioEl, 'src', {
      get: () => internalSrc,
      set: (v: string) => { srcAssigned += 1; internalSrc = v; },
      configurable: true
    });
    await vi.advanceTimersByTimeAsync(3000);
    engine.togglePlay();
    expect(srcAssigned).toBe(1);
    expect(internalSrc).toContain('902.mp3');
    expect(audioEl.play).toHaveBeenCalled();

    // OS pause must NOT trigger background auto-play
    (audioEl.play as any).mockClear();
    playerStore.playing = true;
    engine.onAudioPause();
    await vi.advanceTimersByTimeAsync(35000);
    expect(audioEl.play).not.toHaveBeenCalled();
    engine.destroy();
  });
});
