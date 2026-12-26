import { showToast } from '../../toast.svelte';
import { t } from '../../i18n';
import { platform } from '../../platform';
import type { Track } from '../../types';
import { isForceOffline } from '../../forceOffline.svelte';
import { cachedSongIdSet, PWA_CACHE_NAME, ensureCachedTrackMeta, recordSongPlay } from '../../library/pwaCache.svelte';
import {
  resolveTrackUrl, isSameAudioSource, computeNextTrackOnSkip,
  isTrackUrlExpired, shouldClearStaleTrackUrl, triggerAutoDownloadOnPlay
} from '../playerHelper';
import {
  updateMediaSessionMetadata, updateMediaSessionPlaybackState,
  updateMediaSessionPosition, clearMediaSessionPosition,
  getLastPositionSyncedKey, getCurrentTrackKey
} from '../mediaSession';
import { playerStore, type SetQueueOptions } from '../playerStore.svelte';
import { playbackTelemetry } from '../playbackTelemetry.svelte';
import { sleepTimer } from '../sleepTimer.svelte';
import { audioVisualizer } from '../audioVisualizer.svelte';
import { checkAndTriggerAutoArchive } from '../autoArchive';
import { handleTrackEndedScrobble } from '../scrobble';
import {
  canRetryTrackStream, markTrackStreamRetried, clearTrackStreamRetry,
  clearStreamWatchdog, classifyPlayRejection, bindAndPlayWithWatchdog
} from 'pwa-audio-player';
import type { PlaybackCoreEngine, PlaybackEngineHost } from './types';
import {
  createLocalF3Keeper, createAudioClockHealer, createDisconnectClassifier,
  holdSilentTransition, isSilentWavUrl, applySafeSeek
} from './sharedHelpers';

const ONLINE_PREFERRED_LEVEL = 'exhigh';

/**
 * Mode 1: Native Cache Closed-Loop + Smart Anti-Speaker-Blast
 * - Preserves Tesla/lockscreen dynamic lyrics in ALL situations.
 * - Fixed F3 keeps cached `blob:` tracks alive and resumes in <10ms with 0 network.
 * - 0-dB silent probe + `devicechange` prevents exit-car speaker blast while recovering genuine calls/Siri.
 * - Clock-verified PCM slot healer fixes dead slots and >3.5s mid-song freezes.
 * - Strictly serial cache-first network scheduling (zero concurrent bandwidth contention).
 */
export function createNativeCacheEngine(host: PlaybackEngineHost): PlaybackCoreEngine {
  const f3 = createLocalF3Keeper(host.getAudioEl);
  const healer = createAudioClockHealer({ postResumeCheckMs: 900, freezeThresholdMs: 3500 });
  const disconnect = createDisconnectClassifier();
  const pinnedBlobUrls = new Map<string, string>();
  let intentionalPause = false;
  let isDesired = false;
  let needsReloadOnResume = false;
  let playSessionId = 0;
  let consecutiveSkipCount = 0;
  let serialPrecacheTrackId = '';
  let serialAbort: AbortController | null = null;
  let activeSongSrc = '';

  const getTrackKey = (tr: Track | null | undefined) => (tr?.id != null ? String(tr.id) : tr?.url || '');

  const releaseUnusedBlobs = (keepKeys: Set<string>) => {
    for (const [k, url] of pinnedBlobUrls.entries()) {
      if (!keepKeys.has(k)) {
        try { URL.revokeObjectURL(url); } catch {}
        pinnedBlobUrls.delete(k);
      }
    }
  };

  const resolvePinnedBlobFromCache = async (track: Track): Promise<string | null> => {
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

  const hotReloadAt = (resumeTime: number) => {
    const audioEl = host.getAudioEl();
    const tr = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
    if (!audioEl || !tr) return;
    const src = pinnedBlobUrls.get(getTrackKey(tr)) || activeSongSrc || tr.url;
    if (!src || isSilentWavUrl(src)) { void ensurePlay(false); return; }
    playbackTelemetry.recordEvent('pcm_hot_reload', 'warn', `mode=native-cache at=${resumeTime.toFixed(1)}s`, tr);
    f3.reset(audioEl);
    audioEl.loop = false;
    audioEl.src = src;
    activeSongSrc = src;
    audioEl.play()?.then(() => {
      isDesired = true;
      playerStore.playing = true;
      updateMediaSessionPlaybackState(true);
      applySafeSeek(audioEl, resumeTime, () => updateMediaSessionPosition(audioEl));
    }).catch(() => { void ensurePlay(false); });
  };

  const maybeSerialPrecacheNext = () => {
    if (isForceOffline() || playerStore.playMode === 'single') return;
    const nextTrack = playerStore.getNextTrack();
    if (!nextTrack || nextTrack === playerStore.activeTrack || nextTrack.unplayable) return;
    const nextId = getTrackKey(nextTrack);
    if (!nextId || serialPrecacheTrackId === nextId) return;
    serialPrecacheTrackId = nextId;

    const prevTrack = playerStore.getPrevTrack();
    if (prevTrack && prevTrack !== nextTrack && !prevTrack.url && !prevTrack.unplayable) {
      resolveTrackUrl(prevTrack, { preferredLevel: ONLINE_PREFERRED_LEVEL }).catch(() => {});
    }

    const work = async () => {
      if (cachedSongIdSet.has(Number(nextTrack.id)) || cachedSongIdSet.has(String(nextTrack.id))) {
        await resolvePinnedBlobFromCache(nextTrack);
        return;
      }
      const url = nextTrack.url || (await resolveTrackUrl(nextTrack, { preferredLevel: ONLINE_PREFERRED_LEVEL }));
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
          if (err?.name === 'AbortError' || ctrl.signal.aborted) return;
          if (nextTrack.isLocal) return;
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
        playbackTelemetry.recordPrecache('ok', nextTrack, 'serial_native_cache');
      } catch {
        // Ignore serial precache failures silently
      } finally {
        if (serialAbort === ctrl) serialAbort = null;
      }
    };
    work().catch(() => {});
  };

  const advanceToNextTrack = (track: Track, reason: string, isTrial = false): boolean => {
    f3.reset(host.getAudioEl());
    const res = computeNextTrackOnSkip(track, reason, consecutiveSkipCount, isTrial);
    consecutiveSkipCount = res.nextCount;
    if (!res.hasNext) {
      isDesired = false;
      const el = host.getAudioEl();
      if (el) { intentionalPause = true; disconnect.cancel(); el.pause(); updateMediaSessionPlaybackState(false); }
    }
    return res.hasNext;
  };

  const handleStreamFailure = (track: Track, session: number, reason = t('player.audioStreamFailed')) => {
    if (session !== playSessionId) return;
    clearStreamWatchdog();
    playbackTelemetry.recordStreamFailure(track, reason);
    const key = getTrackKey(track);
    const oldBlob = pinnedBlobUrls.get(key);
    if (oldBlob) { try { URL.revokeObjectURL(oldBlob); } catch {} pinnedBlobUrls.delete(key); }
    if (!track.isLocal && !isForceOffline() && canRetryTrackStream(track)) {
      markTrackStreamRetried(track); track.url = ''; track.unplayable = false; void ensurePlay(true); return;
    }
    track.unplayable = true; track.unplayableReason = reason;
    if (advanceToNextTrack(track, reason, false)) void ensurePlay(true);
  };

  const bindAndStart = (track: Track, url: string, session: number, resetTime: boolean) => {
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    playerStore.loading = false;
    activeSongSrc = url;
    const keep = new Set([getTrackKey(track)]);
    const nextTr = playerStore.getNextTrack();
    if (nextTr) keep.add(getTrackKey(nextTr));
    releaseUnusedBlobs(keep);
    bindAndPlayWithWatchdog({
      audioEl, track, url, session, getCurrentSession: () => playSessionId, resetTime,
      onMetadataSync: () => updateMediaSessionMetadata(track),
      onResetTimeApplied: () => { playerStore.curTime = 0; },
      onWatchdogTimeout: () => { playbackTelemetry.recordWatchdogTimeout(track); handleStreamFailure(track, session, t('player.networkFailed')); },
      onPlaySuccess: () => {
        consecutiveSkipCount = 0; playerStore.playing = true;
        if (resetTime) { try { audioEl.currentTime = 0; } catch {} playerStore.curTime = 0; } else { host.applyPendingSeek(); }
        if (track.isLocal || url.startsWith('blob:')) maybeSerialPrecacheNext();
      },
      onNotAllowed: () => { isDesired = false; playerStore.playing = false; updateMediaSessionPlaybackState(false); },
      onStreamError: () => handleStreamFailure(track, session, t('player.audioStreamFailed'))
    });
  };

  const ensurePlay = async (resetTime = false): Promise<void> => {
    const session = ++playSessionId;
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    f3.reset(audioEl); clearStreamWatchdog(); disconnect.cancel(); intentionalPause = false;
    isDesired = true; needsReloadOnResume = false; healer.resetTrackRetries();
    if (resetTime) { host.setPendingSeekTime(null); clearMediaSessionPosition(); }

    while (true) {
      if (session !== playSessionId) return;
      const track = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
      if (!track) { isDesired = false; playerStore.playing = false; return; }
      const isTrial = playerStore.autoSkipTrial && !track.isLocal && track.freeTrial === true && !track.allowTrial;
      if (isTrial || track.unplayable === true) {
        const reason = isTrial ? t('player.isTrialClip') : (track.unplayableReason || t('player.regionOrCopyrightRestricted'));
        if (!advanceToNextTrack(track, reason, isTrial)) return;
        resetTime = true; continue;
      }
      const cachedBlob = await resolvePinnedBlobFromCache(track);
      if (session !== playSessionId) return;
      if (cachedBlob) { playerStore.playing = true; bindAndStart(track, cachedBlob, session, resetTime); return; }
      if (shouldClearStaleTrackUrl(track, false)) track.url = '';
      if (track.url && !isSilentWavUrl(track.url)) { playerStore.playing = true; bindAndStart(track, track.url, session, resetTime); return; }

      playerStore.playing = true; playerStore.loading = true;
      if (resetTime) playerStore.curTime = 0;
      holdSilentTransition(audioEl);
      try {
        const url = await resolveTrackUrl(track, { preferredLevel: ONLINE_PREFERRED_LEVEL });
        if (session !== playSessionId) return;
        const isTrialAfter = playerStore.autoSkipTrial && !track.isLocal && track.freeTrial === true && !track.allowTrial;
        if (isTrialAfter || !url || track.unplayable) {
          track.unplayable = true; playerStore.loading = false;
          const reason = isTrialAfter ? t('player.isTrialClip') : (track.unplayableReason || t('player.regionOrCopyrightRestricted'));
          if (!advanceToNextTrack(track, reason, isTrialAfter)) return;
          resetTime = true; continue;
        }
        const active = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
        if (active === track) bindAndStart(track, url, session, resetTime);
        return;
      } finally {
        if (session === playSessionId) playerStore.loading = false;
      }
    }
  };

  const pauseAudio = (isSleepTimer = false) => {
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    isDesired = false; intentionalPause = true; clearStreamWatchdog(); disconnect.cancel();
    if (audioEl.currentTime > 0 && !f3.isHolding()) playerStore.curTime = audioEl.currentTime;
    if (isSleepTimer) { f3.reset(audioEl); playerStore.playing = false; updateMediaSessionPlaybackState(false); audioEl.pause(); return; }
    if (platform.isIOS) {
      const curSrc = activeSongSrc || audioEl.src;
      if (f3.handlePause(playerStore.activeTrack, playerStore.curTime, playerStore.duration, curSrc, () => {
        isDesired = true; intentionalPause = false; playerStore.playing = true;
      })) {
        playerStore.playing = false; return;
      }
      if (typeof document === 'undefined' || document.visibilityState === 'hidden') needsReloadOnResume = true;
    }
    audioEl.pause();
  };

  const togglePlay = () => {
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    if (f3.isHolding()) {
      disconnect.cancel(); intentionalPause = false; isDesired = true;
      const cur = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
      const override = cur ? pinnedBlobUrls.get(getTrackKey(cur)) : undefined;
      if (f3.handleResume(() => {
        playerStore.playing = true;
        healer.verifyPostResumeClock(audioEl, playerStore.curTime, hotReloadAt);
      }, override)) {
        playerStore.playing = true; return;
      }
    }
    if (playerStore.loading) {
      playSessionId++; playerStore.loading = false; playerStore.playing = false;
      pauseAudio(); updateMediaSessionPlaybackState(false); showToast(t('player.loadingCancelled'), 'info', 1500); return;
    }
    if (!audioEl.paused && !isSilentWavUrl(audioEl.src)) { pauseAudio(); return; }
    disconnect.cancel(); intentionalPause = false; isDesired = true;
    const cur = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
    const targetSrc = (cur && pinnedBlobUrls.get(getTrackKey(cur))) || cur?.url || '';
    if (!cur || !targetSrc || audioEl.error || isSilentWavUrl(audioEl.src) || (!cur.isLocal && isTrackUrlExpired(cur))) {
      void ensurePlay(false); return;
    }
    const resumeTime = audioEl.currentTime || playerStore.curTime || 0;
    if (platform.isIOS && (needsReloadOnResume || audioEl.readyState < 2 || !isSameAudioSource(audioEl.src, targetSrc))) {
      needsReloadOnResume = false;
      if (resumeTime > 0) host.setPendingSeekTime(resumeTime);
      audioEl.src = targetSrc;
      activeSongSrc = targetSrc;
    }
    audioEl.play()?.then(() => {
      playerStore.playing = true;
      host.applyPendingSeek();
      healer.verifyPostResumeClock(audioEl, resumeTime, hotReloadAt);
    }).catch((err: any) => {
      if (classifyPlayRejection(err) === 'abort') return;
      if (classifyPlayRejection(err) === 'not_allowed') { isDesired = false; playerStore.playing = false; updateMediaSessionPlaybackState(false); return; }
      hotReloadAt(resumeTime);
    });
  };

  return {
    id: 'native-cache',
    mount: () => {
      disconnect.mount();
      healer.startMidSongMonitor(
        () => ({
          audioEl: host.getAudioEl(),
          active: isDesired && !f3.isHolding() && !playerStore.loading,
          trackKey: `${playerStore.activeTrack?.id ?? ''}:${playerStore.qIndex}`
        }),
        (freezeTime) => hotReloadAt(freezeTime)
      );
    },
    destroy: () => {
      playSessionId++; disconnect.destroy(); healer.stop(); serialAbort?.abort(); serialAbort = null;
      clearStreamWatchdog(); f3.reset(host.getAudioEl()); releaseUnusedBlobs(new Set());
    },
    getDesired: () => isDesired,
    ensurePlay, pauseAudio, togglePlay,
    next: async () => {
      f3.reset(host.getAudioEl()); clearMediaSessionPosition(); serialPrecacheTrackId = '';
      if (!playerStore.queue.length) return;
      playerStore.stepNext(); await ensurePlay(true);
    },
    prev: async () => {
      f3.reset(host.getAudioEl()); clearMediaSessionPosition(); serialPrecacheTrackId = '';
      if (!playerStore.queue.length) return;
      playerStore.stepPrev(); await ensurePlay(true);
    },
    seekTo: (targetTime) => {
      const audioEl = host.getAudioEl(); if (!audioEl) return;
      if (f3.isHolding()) { playerStore.curTime = targetTime; f3.updateSavedTime(targetTime); playerStore.save(); return; }
      audioEl.currentTime = targetTime; playerStore.curTime = audioEl.currentTime; playerStore.save();
    },
    clearQueue: () => {
      f3.reset(host.getAudioEl()); playSessionId++; isDesired = false; intentionalPause = true;
      serialAbort?.abort(); serialAbort = null; serialPrecacheTrackId = ''; clearStreamWatchdog(); disconnect.cancel();
      clearTrackStreamRetry(); releaseUnusedBlobs(new Set()); playerStore.loading = false; activeSongSrc = '';
      const el = host.getAudioEl();
      if (el) { el.pause(); try { el.currentTime = 0; } catch {} el.removeAttribute('src'); el.load(); }
      playerStore.clearQueue(); showToast(t('player.queueCleared'), 'info');
    },
    setQueue: (tracks, optionsOrIdx = 0, maybePlaylistId) => {
      f3.reset(host.getAudioEl()); if (!tracks?.length) return;
      const targetPid = typeof optionsOrIdx === 'number' ? (maybePlaylistId ?? null) : (optionsOrIdx?.playlistId ?? null);
      if (targetPid != null && playerStore.playlistId && String(playerStore.playlistId) === String(targetPid) && playerStore.queue.length > 0) {
        showToast(playerStore.playing ? t('player.playingThisPlaylistNow') : t('player.continuePlayingThisPlaylist'), 'info', 1500);
        if (!playerStore.playing) togglePlay();
        return;
      }
      clearTrackStreamRetry(); serialPrecacheTrackId = '';
      playerStore.setQueue(tracks, optionsOrIdx, maybePlaylistId);
      void ensurePlay(true);
      triggerAutoDownloadOnPlay(playerStore.queue[playerStore.qIndex] || playerStore.activeTrack);
    },
    onPlayIndex: (idx) => {
      serialPrecacheTrackId = ''; playerStore.qIndex = idx; playerStore.curTime = 0;
      const el = host.getAudioEl(); if (el) { try { el.currentTime = 0; } catch {} }
      void ensurePlay(true);
    },
    onToggleMode: () => {
      if (playerStore.togglePlayMode() === 'shuffle') showToast(t('player.shuffledNotice'), 'info', 2000);
      serialPrecacheTrackId = '';
    },
    onShuffle: () => { playerStore.shuffleQueue(); serialPrecacheTrackId = ''; },
    handleVisibilityChange: () => {
      const el = host.getAudioEl(); if (!el || f3.isHolding()) return;
      if (document.visibilityState === 'hidden') {
        if (el.currentTime > 0) playerStore.curTime = el.currentTime;
        playerStore.save();
        if (platform.isIOS && el.paused) needsReloadOnResume = true;
        return;
      }
      if (!el.paused && el.currentTime > 0) playerStore.curTime = el.currentTime;
    },
    handleForegroundFocus: () => {},
    onAudioPlay: () => {
      if (f3.isHolding()) return;
      clearStreamWatchdog(); intentionalPause = false; isDesired = true; playerStore.playing = true;
      const el = host.getAudioEl();
      if (el) { if (!platform.isIOS && platform.canUseAudioProcessing) audioVisualizer.attach(el); audioVisualizer.setPlaybackActive(true); }
      host.bindMediaSessionHandlers(); updateMediaSessionPlaybackState(true);
      if (playerStore.activeTrack) { updateMediaSessionMetadata(playerStore.activeTrack); if (playerStore.activeTrack.id) recordSongPlay(playerStore.activeTrack.id); }
      updateMediaSessionPosition(el);
    },
    onAudioPause: () => {
      const el = host.getAudioEl();
      if (f3.isHolding() || el?.ended || playerStore.loading || !el) return;
      audioVisualizer.setPlaybackActive(false);
      if (el.currentTime > 0 && !isSilentWavUrl(el.src)) { playerStore.curTime = el.currentTime; playerStore.save(); }
      const wasPlaying = playerStore.playing;
      playerStore.playing = false;
      const curTime = playerStore.curTime;
      const dur = el.duration && isFinite(el.duration) ? el.duration : playerStore.duration;
      if (intentionalPause || !wasPlaying || (dur > 1 && curTime >= dur - 0.8)) {
        intentionalPause = false;
        updateMediaSessionPlaybackState(false);
        updateMediaSessionPosition(el);
        return;
      }
      const savedSrc = activeSongSrc || el.src;
      disconnect.classifyUnexpectedPause(el, savedSrc, curTime, {
        onBluetoothDisconnect: () => {
          isDesired = false; playerStore.playing = false; needsReloadOnResume = true;
          updateMediaSessionPlaybackState(false); updateMediaSessionPosition(el);
          playbackTelemetry.recordEvent('bt_disconnect_paused', 'info', `mode=native-cache at=${curTime.toFixed(1)}s`, playerStore.activeTrack);
        },
        onSystemInterruption: () => {
          playbackTelemetry.recordEvent('os_interruption_detected', 'warn', `mode=native-cache at=${curTime.toFixed(1)}s`, playerStore.activeTrack);
          updateMediaSessionPlaybackState(false);
        },
        onInterruptionEnded: (_src, savedT) => {
          hotReloadAt(savedT);
          healer.verifyPostResumeClock(el, savedT, hotReloadAt);
        }
      });
    },
    onAudioTimeUpdate: (e) => {
      if (f3.isHolding() || sleepTimer.checkTick(() => host.handleSleepTimerTrigger())) return;
      const a = e.currentTarget as HTMLAudioElement;
      if (isSilentWavUrl(a.src)) return;
      playerStore.curTime = a.currentTime;
      if (a.duration && !isNaN(a.duration) && isFinite(a.duration)) {
        playerStore.duration = a.duration;
        if (getLastPositionSyncedKey() !== getCurrentTrackKey() && a.duration > 0) updateMediaSessionPosition(a);
        if (a.buffered && a.buffered.length > 0 && a.buffered.end(a.buffered.length - 1) >= a.duration - 1) {
          maybeSerialPrecacheNext();
        }
      }
      if (playerStore.activeTrack && playerStore.duration > 0) checkAndTriggerAutoArchive(playerStore.activeTrack, a.currentTime, playerStore.duration);
      if (playerStore.curTime > 0) { try { localStorage.setItem('wyy_player_time', String(playerStore.curTime)); } catch {} }
      host.syncLyricMetadata(a.currentTime);
    },
    onAudioLoadedMetadata: (e) => {
      if (f3.isHolding()) return;
      const a = e.currentTarget as HTMLAudioElement;
      if (isSilentWavUrl(a.src)) return;
      if (a.duration && !isNaN(a.duration) && isFinite(a.duration)) playerStore.duration = a.duration;
      host.bindMediaSessionHandlers(); updateMediaSessionPosition(a); void host.checkRestrictedAudio(a);
    },
    onAudioSeeked: (e) => {
      if (f3.isHolding()) return;
      const a = e.currentTarget as HTMLAudioElement;
      if (isSilentWavUrl(a.src)) return;
      host.bindMediaSessionHandlers(); updateMediaSessionPosition(a);
      host.syncLyricMetadata(a.currentTime, true);
    },
    onAudioError: () => {
      if (f3.isHolding()) return;
      const el = host.getAudioEl(); if (!el || isSilentWavUrl(el.src)) return;
      const cur = playerStore.activeTrack;
      if (cur && (playerStore.playing || isDesired)) handleStreamFailure(cur, playSessionId, t('player.audioStreamFailed'));
    },
    onAudioEnded: (e) => {
      if (f3.isHolding()) return;
      disconnect.cancel(); clearStreamWatchdog();
      if (sleepTimer.isEndOfTrack()) { sleepTimer.cancelTimer(); host.handleSleepTimerTrigger(); return; }
      const a = e.currentTarget as HTMLAudioElement;
      if (isSilentWavUrl(a.src)) return;
      handleTrackEndedScrobble(playerStore.activeTrack, a.duration, playerStore.playlistId);
      if (playerStore.playMode === 'single') {
        playerStore.curTime = 0; playerStore.playing = true; isDesired = true;
        try { a.currentTime = 0; } catch {} a.play()?.catch(() => { void ensurePlay(true); });
      } else {
        serialPrecacheTrackId = ''; playerStore.stepNext(); void ensurePlay(true);
      }
    }
  };
}
