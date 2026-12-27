import type { Track } from '../../types';
import { isForceOffline } from '../../forceOffline.svelte';
import { cachedSongIdSet, PWA_CACHE_NAME, ensureCachedTrackMeta } from '../../library/pwaCache.svelte';
import { resolveTrackUrl } from '../playerHelper';
import { updateMediaSessionPlaybackState, updateMediaSessionPosition } from '../mediaSession';
import { playerStore } from '../playerStore.svelte';
import { playbackTelemetry } from '../playbackTelemetry.svelte';
import { isSilentWavUrl } from './sharedHelpers';

const POST_RESUME_VERIFY_MS = 1200;
const MID_SONG_FREEZE_MS = 5000;
const MID_SONG_POLL_MS = 1500;
const MAX_HEAL_RETRIES = 2;

export function getV11TrackKey(tr: Track | null | undefined): string {
  return tr?.id != null ? String(tr.id) : tr?.url || '';
}

export function stopSilentTransition(audioEl: HTMLAudioElement | null): void {
  if (!audioEl) return;
  try { audioEl.loop = false; } catch {}
  if (isSilentWavUrl(audioEl.src)) {
    try { audioEl.pause(); } catch {}
  }
}

export function flushAndBindSrc(audioEl: HTMLAudioElement, src: string): void {
  audioEl.loop = false;
  try { audioEl.pause(); } catch {}
  audioEl.removeAttribute('src');
  try { audioEl.load(); } catch {}
  audioEl.src = src;
}

export function syncPausedMediaSession(
  el: HTMLAudioElement | null,
  fallbackPos: number,
  fallbackDur: number
): void {
  if (el) {
    const dur = el.duration && isFinite(el.duration) ? el.duration : fallbackDur;
    if (dur > 0) updateMediaSessionPosition(el, fallbackPos, dur);
  }
  updateMediaSessionPlaybackState(false);
}

export interface V11BlobCacheManager {
  getPinned: (key: string) => string | undefined;
  revokeKey: (key: string) => void;
  releaseUnused: (keepKeys: Set<string>) => void;
  resolveFromCache: (track: Track) => Promise<string | null>;
  warmAsync: (track: Track) => void;
  maybeSerialPrecacheNext: () => void;
  resetPrecacheKey: () => void;
  clearAll: () => void;
}

export function createV11BlobCacheManager(options: {
  onlinePreferredLevel: string;
  getActiveTrack: () => Track | null;
}): V11BlobCacheManager {
  const pinnedBlobUrls = new Map<string, string>();
  let serialPrecacheTrackId = '';
  let serialAbort: AbortController | null = null;

  const revokeKey = (key: string) => {
    const url = pinnedBlobUrls.get(key);
    if (!url) return;
    try { URL.revokeObjectURL(url); } catch {}
    pinnedBlobUrls.delete(key);
  };

  const releaseUnused = (keepKeys: Set<string>) => {
    for (const [k, url] of pinnedBlobUrls.entries()) {
      if (!keepKeys.has(k)) {
        try { URL.revokeObjectURL(url); } catch {}
        pinnedBlobUrls.delete(k);
      }
    }
  };

  const resolveFromCache = async (track: Track): Promise<string | null> => {
    if (!track.id || typeof caches === 'undefined' || typeof URL?.createObjectURL !== 'function') return null;
    const idStr = String(track.id);
    if (!cachedSongIdSet.has(Number(track.id)) && !cachedSongIdSet.has(idStr)) return null;
    const existing = pinnedBlobUrls.get(idStr);
    if (existing) return existing;
    try {
      const cache = await caches.open(PWA_CACHE_NAME);
      const matched = (await cache.match(`/v3/stream?id=${idStr}`)) || (track.url ? await cache.match(track.url) : undefined);
      if (!matched) return null;
      const blob = await matched.blob();
      if (!blob || blob.size < 200_000) return null;
      const blobUrl = URL.createObjectURL(blob);
      pinnedBlobUrls.set(idStr, blobUrl);
      return blobUrl;
    } catch {
      return null;
    }
  };

  const warmAsync = (track: Track) => {
    if (!track.id || pinnedBlobUrls.has(String(track.id))) return;
    resolveFromCache(track).catch(() => {});
  };

  const maybeSerialPrecacheNext = () => {
    if (isForceOffline() || playerStore.playMode === 'single') return;
    const nextTrack = playerStore.getNextTrack();
    if (!nextTrack || nextTrack === options.getActiveTrack() || nextTrack.unplayable) return;
    const nextId = getV11TrackKey(nextTrack);
    if (!nextId || serialPrecacheTrackId === nextId) return;
    serialPrecacheTrackId = nextId;

    const prevTrack = playerStore.getPrevTrack();
    if (prevTrack && prevTrack !== nextTrack && !prevTrack.url && !prevTrack.unplayable) {
      resolveTrackUrl(prevTrack, { preferredLevel: options.onlinePreferredLevel }).catch(() => {});
    }

    const work = async () => {
      if (cachedSongIdSet.has(Number(nextTrack.id)) || cachedSongIdSet.has(String(nextTrack.id))) {
        await resolveFromCache(nextTrack);
        return;
      }
      const url = nextTrack.url || (await resolveTrackUrl(nextTrack, { preferredLevel: options.onlinePreferredLevel }));
      if (!url || !nextTrack.id || nextTrack.freeTrial || isForceOffline()) return;
      serialAbort?.abort();
      const ctrl = new AbortController();
      serialAbort = ctrl;
      try {
        let resp: Response;
        try {
          resp = await fetch(url, { signal: ctrl.signal });
          if (!resp.ok && !nextTrack.isLocal) throw new Error(`HTTP ${resp.status}`);
        } catch (err: any) {
          if (err?.name === 'AbortError' || ctrl.signal.aborted || nextTrack.isLocal) return;
          resp = await fetch(`/v3/stream/online?url=${encodeURIComponent(url)}`, { signal: ctrl.signal });
        }
        if (ctrl.signal.aborted || !resp.ok) return;
        const blob = await resp.blob();
        if (ctrl.signal.aborted || blob.size < 200_000) return;
        if (!nextTrack.isLocal && playerStore.autoSkipTrial && !nextTrack.allowTrial && blob.size < 1_250_000) {
          nextTrack.freeTrial = true;
          return;
        }
        if (typeof caches !== 'undefined') {
          const cacheKey = `/v3/stream?id=${String(nextTrack.id)}`;
          const cache = await caches.open(PWA_CACHE_NAME);
          const headers = new Headers(resp.headers || undefined);
          if (!headers.get('Content-Type')) headers.set('Content-Type', blob.type || 'audio/mpeg');
          await cache.put(cacheKey, new Response(blob, { status: 200, headers }));
          ensureCachedTrackMeta(nextTrack, cacheKey, blob.size);
          window.dispatchEvent(new CustomEvent('wyy:browser-cache-updated', { detail: { id: String(nextTrack.id) } }));
        }
        if (typeof URL?.createObjectURL === 'function') {
          pinnedBlobUrls.set(nextId, URL.createObjectURL(blob));
        }
        playbackTelemetry.recordPrecache('ok', nextTrack, 'serial_native_cache_v11');
      } catch {
        // Ignore serial precache failures silently
      } finally {
        if (serialAbort === ctrl) serialAbort = null;
      }
    };
    work().catch(() => {});
  };

  return {
    getPinned: (key) => (key ? pinnedBlobUrls.get(key) : undefined),
    revokeKey,
    releaseUnused,
    resolveFromCache,
    warmAsync,
    maybeSerialPrecacheNext,
    resetPrecacheKey: () => { serialPrecacheTrackId = ''; },
    clearAll: () => {
      serialAbort?.abort();
      serialAbort = null;
      serialPrecacheTrackId = '';
      releaseUnused(new Set());
    }
  };
}

export interface V11ClockGuard {
  schedulePostResumeVerify: (
    audioEl: HTMLAudioElement,
    expectedTime: number,
    expectedKey: string,
    expectedSession: number
  ) => void;
  clearPostResumeVerify: () => void;
  startMonitor: () => void;
  stopMonitor: () => void;
  resetTrackRetries: () => void;
}

export function createV11ClockGuard(options: {
  getAudioEl: () => HTMLAudioElement | null;
  getState: () => {
    active: boolean;
    trackKey: string;
    sessionId: number;
    currentTrackKey: string;
    fallbackTime: number;
  };
  onHotReload: (resumeTime: number) => void;
}): V11ClockGuard {
  let verifyTimer: ReturnType<typeof setTimeout> | null = null;
  let monitorTimer: ReturnType<typeof setInterval> | null = null;
  let lastTrackKey = '';
  let lastProgressTime = 0;
  let lastProgressAt = 0;
  let healAttempts = 0;

  const clearPostResumeVerify = () => {
    if (verifyTimer !== null) {
      clearTimeout(verifyTimer);
      verifyTimer = null;
    }
  };

  const stopMonitor = () => {
    if (monitorTimer !== null) {
      clearInterval(monitorTimer);
      monitorTimer = null;
    }
  };

  const schedulePostResumeVerify = (
    audioEl: HTMLAudioElement,
    expectedTime: number,
    expectedKey: string,
    expectedSession: number
  ) => {
    clearPostResumeVerify();
    const startSnapshot = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
    verifyTimer = setTimeout(() => {
      verifyTimer = null;
      const st = options.getState();
      if (expectedSession !== st.sessionId || !st.active || st.currentTrackKey !== expectedKey) return;
      if (audioEl.paused || audioEl.ended || isSilentWavUrl(audioEl.src)) return;
      if (audioEl.readyState < 3 && audioEl.networkState === 2) return;
      const cur = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
      if (Math.abs(cur - startSnapshot) < 0.15) {
        options.onHotReload(expectedTime > 0 ? expectedTime : startSnapshot);
      }
    }, POST_RESUME_VERIFY_MS);
  };

  const startMonitor = () => {
    stopMonitor();
    lastProgressAt = Date.now();
    monitorTimer = setInterval(() => {
      const audioEl = options.getAudioEl();
      const st = options.getState();
      const now = Date.now();
      if (st.trackKey !== lastTrackKey) {
        lastTrackKey = st.trackKey;
        lastProgressAt = now;
        lastProgressTime = audioEl && Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
        healAttempts = 0;
        return;
      }
      if (!st.active || !audioEl || audioEl.paused || audioEl.ended || isSilentWavUrl(audioEl.src) || audioEl.readyState < 3) {
        lastProgressAt = now;
        lastProgressTime = audioEl && Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
        return;
      }
      const cur = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
      if (Math.abs(cur - lastProgressTime) >= 0.15) {
        lastProgressTime = cur;
        lastProgressAt = now;
        return;
      }
      if (healAttempts < MAX_HEAL_RETRIES && now - lastProgressAt >= MID_SONG_FREEZE_MS) {
        healAttempts += 1;
        lastProgressAt = now;
        options.onHotReload(cur > 0 ? cur : st.fallbackTime);
      }
    }, MID_SONG_POLL_MS);
  };

  return {
    schedulePostResumeVerify,
    clearPostResumeVerify,
    startMonitor,
    stopMonitor,
    resetTrackRetries: () => {
      healAttempts = 0;
      lastProgressAt = Date.now();
    }
  };
}
