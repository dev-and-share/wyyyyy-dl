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

  it('all 5 engines preserve syncLyricMetadata on timeupdate and seeked', () => {
    const modes = ['native-cache-v11', 'native-cache', 'os-direct', 'clean-a2dp', 'legacy-f3'] as const;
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

  it('native-cache-v11 stops cleanly on unexpected OS pause without silent WAV probe or auto-play', async () => {
    vi.useFakeTimers();
    const setPositionState = vi.fn();
    const mockMediaSession = { setActionHandler: vi.fn(), setPositionState, metadata: null, playbackState: 'playing' };
    Object.defineProperty(navigator, 'mediaSession', { value: mockMediaSession, writable: true, configurable: true });
    const host = makeHost(audioEl);
    const engine = createPlaybackEngine('native-cache-v11', host);
    engine.mount();

    const tr: Track = { id: 1101, name: 'V11 Song', artist: 'A', url: 'https://cdn.example/1101.mp3', isLocal: false };
    playerStore.setQueue([tr], 0);
    await engine.ensurePlay(true);
    expect(audioEl.play).toHaveBeenCalledTimes(1);

    (audioEl.play as any).mockClear();
    playerStore.playing = true;
    Object.defineProperty(audioEl, 'currentTime', { value: 73, writable: true, configurable: true });
    engine.onAudioPause();
    await vi.advanceTimersByTimeAsync(35000);

    expect(audioEl.src).toContain('1101.mp3');
    expect(audioEl.src).not.toBe(getSilentWavUrl());
    expect(audioEl.play).not.toHaveBeenCalled();
    expect(playerStore.curTime).toBe(73);
    expect(mockMediaSession.playbackState).toBe('paused');
    engine.destroy();
  });

  it('native-cache-v11 calls play synchronously on ensurePlay with url and preserves breakpoint on expired togglePlay', () => {
    const host = makeHost(audioEl);
    const engine = createPlaybackEngine('native-cache-v11', host);
    engine.mount();

    const tr: Track = { id: 1102, name: 'Sync Track', artist: 'B', url: 'https://cdn.example/1102.mp3', isLocal: false };
    playerStore.setQueue([tr], 0);
    void engine.ensurePlay(true);
    expect(audioEl.play).toHaveBeenCalledTimes(1);

    // Expired online URL (>12 min) must store pendingSeekTime before fallback ensurePlay(false)
    const expiredTr: Track = {
      id: 1103, name: 'Expired', artist: 'B', url: 'https://cdn.example/expired.mp3', isLocal: false,
      _resolvedAt: Date.now() - 20 * 60 * 1000
    } as Track;
    playerStore.setQueue([expiredTr], 0);
    playerStore.curTime = 95;
    Object.defineProperty(audioEl, 'paused', { value: true, writable: true, configurable: true });
    Object.defineProperty(audioEl, 'currentTime', { value: 95, writable: true, configurable: true });
    audioEl.src = expiredTr.url!;
    engine.togglePlay();
    expect(host.getPendingSeekTime()).toBe(95);
    engine.destroy();
  });

  it('native-cache-v11 guards lockscreen fake progress, track mismatch, and buffering monitor', async () => {
    vi.useFakeTimers();
    const setPositionState = vi.fn();
    const mockMediaSession = { setActionHandler: vi.fn(), setPositionState, metadata: null, playbackState: 'none' };
    Object.defineProperty(navigator, 'mediaSession', { value: mockMediaSession, writable: true, configurable: true });
    const host = makeHost(audioEl);
    const engine = createPlaybackEngine('native-cache-v11', host);
    engine.mount();

    // Lockscreen guard: paused metadata & silent onAudioPlay must not start fake progress
    Object.defineProperty(audioEl, 'paused', { value: true, writable: true, configurable: true });
    audioEl.src = 'https://cdn.example/a.mp3';
    engine.onAudioLoadedMetadata({ currentTarget: audioEl } as unknown as Event);
    expect(setPositionState).not.toHaveBeenCalled();
    expect(mockMediaSession.playbackState).toBe('paused');

    audioEl.src = getSilentWavUrl();
    playerStore.playing = false;
    engine.onAudioPlay();
    expect(playerStore.playing).toBe(false);

    // Track mismatch guard: switching A -> B clears activeSongSrc so F3 latches B, not A
    const trA: Track = { id: 1104, name: 'A', artist: 'X', url: 'https://cdn.example/A.mp3', isLocal: false };
    const trB: Track = { id: 1105, name: 'B', artist: 'Y', url: 'https://cdn.example/B.mp3', isLocal: false };
    audioEl.load = vi.fn();
    playerStore.setQueue([trA, trB], 0);
    await engine.ensurePlay(true);
    playerStore.qIndex = 1;
    engine.pauseAudio();
    expect(audioEl.src).toBe(getSilentWavUrl());
    engine.togglePlay();
    expect(audioEl.src).toContain('B.mp3');
    expect(audioEl.src).not.toContain('A.mp3');

    // Buffering-safe monitor: no hot reload when readyState < 3; reloads when readyState >= 3 & stalled >= 5s
    playerStore.setQueue([trB], 0);
    audioEl.src = trB.url!;
    Object.defineProperty(audioEl, 'paused', { value: false, writable: true, configurable: true });
    Object.defineProperty(audioEl, 'readyState', { value: 2, writable: true, configurable: true });
    Object.defineProperty(audioEl, 'currentTime', { value: 30, writable: true, configurable: true });
    await engine.ensurePlay(false);
    (audioEl.play as any).mockClear();
    await vi.advanceTimersByTimeAsync(7000);
    expect(audioEl.play).not.toHaveBeenCalled();

    Object.defineProperty(audioEl, 'readyState', { value: 4, writable: true, configurable: true });
    await vi.advanceTimersByTimeAsync(6500);
    expect(audioEl.play).toHaveBeenCalled();

    // F3 keep-alive protects cached blob: URLs
    const blobUrl = 'blob:http://localhost/v11-cached';
    const trBlob: Track = { id: 1106, name: 'Blob', artist: 'Z', url: blobUrl, isLocal: true };
    playerStore.setQueue([trBlob], 0);
    audioEl.src = blobUrl;
    audioEl.load = vi.fn();
    Object.defineProperty(audioEl, 'paused', { value: false, writable: true, configurable: true });
    engine.pauseAudio();
    expect(audioEl.src).toBe(getSilentWavUrl());
    engine.destroy();
  });
});
