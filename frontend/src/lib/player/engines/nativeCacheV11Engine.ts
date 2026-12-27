import { showToast } from '../../toast.svelte';
import { t } from '../../i18n';
import { platform } from '../../platform';
import type { Track } from '../../types';
import { isForceOffline } from '../../forceOffline.svelte';
import { recordSongPlay } from '../../library/pwaCache.svelte';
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
import { createLocalF3Keeper, holdSilentTransition, isSilentWavUrl, applySafeSeek } from './sharedHelpers';
import {
  getV11TrackKey, stopSilentTransition, flushAndBindSrc, syncPausedMediaSession,
  createV11BlobCacheManager, createV11ClockGuard
} from './nativeCacheV11Helpers';

const ONLINE_PREFERRED_LEVEL = 'exhigh';

/**
 * Mode 1.1: Native Cache Closed-Loop (Isolated Fixed Revision)
 * - Keeps Mode 1's cached-Blob F3 keep-alive, lockscreen lyrics, and serial 320k precache.
 * - Strict clean stop on unexpected OS pause (zero +120ms silent WAV probe / zero background play timers).
 * - Sync user-gesture fast path in ensurePlay (no await before play() or holdSilentTransition).
 * - Preserves breakpoint before falling back to ensurePlay(false) and flushes wedged CoreAudio slots on rebind.
 * - Never triggers lockscreen fake progress when paused/silent (never passes playbackRate: 0 to setPositionState).
 * - Guards activeSongSrc with activeSongKey and cancels stale post-resume timers to prevent track mismatch.
 * - Buffering-safe mid-song monitor (only heals when readyState >= 3 and stalled >= 5s).
 */
export function createNativeCacheV11Engine(host: PlaybackEngineHost): PlaybackCoreEngine {
  const f3 = createLocalF3Keeper(host.getAudioEl);
  let intentionalPause = false;
  let isDesired = false;
  let needsReloadOnResume = false;
  let playSessionId = 0;
  let consecutiveSkipCount = 0;
  let savedPauseTime = 0;
  let activeSongSrc = '';
  let activeSongKey = '';

  const getCurrentActiveTrack = () => playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
  const clearActiveSource = () => { activeSongSrc = ''; activeSongKey = ''; };
  const syncPaused = (el: HTMLAudioElement | null, pos?: number) =>
    syncPausedMediaSession(el, pos ?? savedPauseTime, playerStore.duration);

  const cacheMgr = createV11BlobCacheManager({
    onlinePreferredLevel: ONLINE_PREFERRED_LEVEL,
    getActiveTrack: getCurrentActiveTrack
  });

  const resolvePreferredTrackSrc = (tr: Track | null | undefined, audioEl?: HTMLAudioElement | null): string => {
    if (!tr) return '';
    const key = getV11TrackKey(tr);
    const pinned = cacheMgr.getPinned(key);
    if (pinned) return pinned;
    if (tr.url && !isSilentWavUrl(tr.url)) return tr.url;
    if (key && activeSongKey === key && activeSongSrc && !isSilentWavUrl(activeSongSrc)) return activeSongSrc;
    if (audioEl?.src && !isSilentWavUrl(audioEl.src) && activeSongKey === key) return audioEl.src;
    return '';
  };

  let clockGuard: ReturnType<typeof createV11ClockGuard>;

  const hotReloadAt = (resumeTime: number) => {
    const audioEl = host.getAudioEl();
    const tr = getCurrentActiveTrack();
    if (!audioEl || !tr) return;
    const key = getV11TrackKey(tr);
    const src = cacheMgr.getPinned(key) || (tr.url && !isSilentWavUrl(tr.url) ? tr.url : '') || (activeSongKey === key ? activeSongSrc : '');
    if (!src || isSilentWavUrl(src)) {
      if (resumeTime > 0) host.setPendingSeekTime(resumeTime);
      void ensurePlay(false);
      return;
    }
    playbackTelemetry.recordEvent('pcm_hot_reload', 'warn', `mode=native-cache-v11 at=${resumeTime.toFixed(1)}s`, tr);
    clockGuard.clearPostResumeVerify();
    f3.reset(audioEl);
    flushAndBindSrc(audioEl, src);
    activeSongSrc = src;
    activeSongKey = key;
    audioEl.play()?.then(() => {
      if (getV11TrackKey(getCurrentActiveTrack()) !== key) return;
      isDesired = true;
      playerStore.playing = true;
      updateMediaSessionPlaybackState(true);
      applySafeSeek(audioEl, resumeTime, () => updateMediaSessionPosition(audioEl));
    }).catch(() => {
      if (resumeTime > 0) host.setPendingSeekTime(resumeTime);
      void ensurePlay(false);
    });
  };

  clockGuard = createV11ClockGuard({
    getAudioEl: host.getAudioEl,
    getState: () => {
      const tr = getCurrentActiveTrack();
      return {
        active: isDesired && !f3.isHolding() && !playerStore.loading,
        trackKey: `${tr?.id ?? ''}:${playerStore.qIndex}`,
        sessionId: playSessionId,
        currentTrackKey: getV11TrackKey(tr),
        fallbackTime: savedPauseTime
      };
    },
    onHotReload: hotReloadAt
  });

  const advanceToNextTrack = (track: Track, reason: string, isTrial = false): boolean => {
    clockGuard.clearPostResumeVerify();
    clearActiveSource();
    f3.reset(host.getAudioEl());
    const res = computeNextTrackOnSkip(track, reason, consecutiveSkipCount, isTrial);
    consecutiveSkipCount = res.nextCount;
    if (!res.hasNext) {
      isDesired = false;
      const el = host.getAudioEl();
      if (el) { intentionalPause = true; stopSilentTransition(el); el.pause(); syncPaused(el, savedPauseTime || playerStore.curTime); }
    }
    return res.hasNext;
  };

  const handleStreamFailure = (track: Track, session: number, reason = t('player.audioStreamFailed')) => {
    if (session !== playSessionId) return;
    clearStreamWatchdog();
    clockGuard.clearPostResumeVerify();
    playbackTelemetry.recordStreamFailure(track, reason);
    cacheMgr.revokeKey(getV11TrackKey(track));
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
    activeSongKey = getV11TrackKey(track);
    const keep = new Set([activeSongKey]);
    const nextTr = playerStore.getNextTrack();
    if (nextTr) keep.add(getV11TrackKey(nextTr));
    cacheMgr.releaseUnused(keep);
    bindAndPlayWithWatchdog({
      audioEl, track, url, session, getCurrentSession: () => playSessionId, resetTime,
      onMetadataSync: () => updateMediaSessionMetadata(track),
      onResetTimeApplied: () => { playerStore.curTime = 0; },
      onWatchdogTimeout: () => { playbackTelemetry.recordWatchdogTimeout(track); handleStreamFailure(track, session, t('player.networkFailed')); },
      onPlaySuccess: () => {
        consecutiveSkipCount = 0; playerStore.playing = true;
        if (resetTime) { try { audioEl.currentTime = 0; } catch {} playerStore.curTime = 0; savedPauseTime = 0; } else { host.applyPendingSeek(); }
        if (track.isLocal || url.startsWith('blob:')) cacheMgr.maybeSerialPrecacheNext();
      },
      onNotAllowed: () => {
        isDesired = false; playerStore.playing = false;
        stopSilentTransition(audioEl);
        syncPaused(audioEl, savedPauseTime || playerStore.curTime);
      },
      onStreamError: () => handleStreamFailure(track, session, t('player.audioStreamFailed'))
    });
  };

  const ensurePlay = async (resetTime = false): Promise<void> => {
    const session = ++playSessionId;
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    clockGuard.clearPostResumeVerify();
    f3.reset(audioEl); clearStreamWatchdog(); clearActiveSource();
    intentionalPause = false; isDesired = true; needsReloadOnResume = false;
    clockGuard.resetTrackRetries();
    if (resetTime) { host.setPendingSeekTime(null); savedPauseTime = 0; clearMediaSessionPosition(); }

    while (true) {
      if (session !== playSessionId) return;
      const track = getCurrentActiveTrack();
      if (!track) { isDesired = false; playerStore.playing = false; stopSilentTransition(audioEl); return; }
      const isTrial = playerStore.autoSkipTrial && !track.isLocal && track.freeTrial === true && !track.allowTrial;
      if (isTrial || track.unplayable === true) {
        stopSilentTransition(audioEl);
        const reason = isTrial ? t('player.isTrialClip') : (track.unplayableReason || t('player.regionOrCopyrightRestricted'));
        if (!advanceToNextTrack(track, reason, isTrial)) return;
        resetTime = true; continue;
      }

      // Sync fast path: zero await before audioEl.play() to preserve iOS gesture token
      const pinnedBlob = cacheMgr.getPinned(getV11TrackKey(track));
      if (pinnedBlob) { playerStore.playing = true; bindAndStart(track, pinnedBlob, session, resetTime); return; }
      if (shouldClearStaleTrackUrl(track, false)) track.url = '';
      if (track.url && !isSilentWavUrl(track.url)) {
        playerStore.playing = true;
        bindAndStart(track, track.url, session, resetTime);
        cacheMgr.warmAsync(track);
        return;
      }

      // Async slow path: synchronously claim gesture BEFORE first await
      playerStore.playing = true; playerStore.loading = true;
      if (resetTime) playerStore.curTime = 0;
      holdSilentTransition(audioEl);
      try {
        const cachedBlob = await cacheMgr.resolveFromCache(track);
        if (session !== playSessionId) return;
        if (cachedBlob) { playerStore.playing = true; bindAndStart(track, cachedBlob, session, resetTime); return; }
        const url = await resolveTrackUrl(track, { preferredLevel: ONLINE_PREFERRED_LEVEL });
        if (session !== playSessionId) return;
        const isTrialAfter = playerStore.autoSkipTrial && !track.isLocal && track.freeTrial === true && !track.allowTrial;
        if (isTrialAfter || !url || track.unplayable) {
          track.unplayable = true; playerStore.loading = false; stopSilentTransition(audioEl);
          const reason = isTrialAfter ? t('player.isTrialClip') : (track.unplayableReason || t('player.regionOrCopyrightRestricted'));
          if (!advanceToNextTrack(track, reason, isTrialAfter)) return;
          resetTime = true; continue;
        }
        if (getCurrentActiveTrack() === track) bindAndStart(track, url, session, resetTime);
        return;
      } catch {
        if (session === playSessionId) {
          stopSilentTransition(audioEl); isDesired = false; playerStore.playing = false;
          syncPaused(audioEl, savedPauseTime || playerStore.curTime);
        }
        return;
      } finally {
        if (session === playSessionId) {
          playerStore.loading = false;
          if (!isDesired || !playerStore.playing) stopSilentTransition(audioEl);
        }
      }
    }
  };

  const pauseAudio = (isSleepTimer = false) => {
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    clockGuard.clearPostResumeVerify();
    isDesired = false; intentionalPause = true; clearStreamWatchdog();
    const cur = (audioEl.currentTime > 0 && !f3.isHolding() && !isSilentWavUrl(audioEl.src)) ? audioEl.currentTime : playerStore.curTime;
    savedPauseTime = cur; playerStore.curTime = cur;
    if (isSleepTimer) {
      f3.reset(audioEl); stopSilentTransition(audioEl);
      playerStore.playing = false; audioEl.pause(); syncPaused(audioEl, cur); return;
    }
    if (platform.isIOS) {
      const tr = getCurrentActiveTrack();
      if (f3.handlePause(tr, cur, playerStore.duration, resolvePreferredTrackSrc(tr, audioEl), () => {
        isDesired = true; intentionalPause = false; playerStore.playing = true;
      })) {
        playerStore.playing = false; return;
      }
      if (typeof document === 'undefined' || document.visibilityState === 'hidden') needsReloadOnResume = true;
    }
    audioEl.pause();
    syncPaused(audioEl, cur);
  };

  const togglePlay = () => {
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    if (f3.isHolding()) {
      clockGuard.clearPostResumeVerify(); intentionalPause = false; isDesired = true;
      const cur = getCurrentActiveTrack();
      const curKey = getV11TrackKey(cur);
      const capturedSession = playSessionId;
      if (f3.handleResume(() => {
        if (capturedSession !== playSessionId || getV11TrackKey(getCurrentActiveTrack()) !== curKey) return;
        playerStore.playing = true;
        clockGuard.schedulePostResumeVerify(audioEl, savedPauseTime || playerStore.curTime, curKey, capturedSession);
      }, cacheMgr.getPinned(curKey))) {
        playerStore.playing = true; return;
      }
    }
    if (playerStore.loading) {
      playSessionId++; playerStore.loading = false; playerStore.playing = false;
      stopSilentTransition(audioEl); pauseAudio(); showToast(t('player.loadingCancelled'), 'info', 1500); return;
    }
    if (!audioEl.paused && !isSilentWavUrl(audioEl.src)) { pauseAudio(); return; }
    clockGuard.clearPostResumeVerify(); intentionalPause = false; isDesired = true;
    const cur = getCurrentActiveTrack();
    const curKey = getV11TrackKey(cur);
    const resumeTime = savedPauseTime > 0
      ? savedPauseTime
      : (audioEl.currentTime > 0 && !isSilentWavUrl(audioEl.src) ? audioEl.currentTime : (playerStore.curTime || 0));
    const targetSrc = cacheMgr.getPinned(curKey) || (cur?.url && !isSilentWavUrl(cur.url) ? cur.url : '') || '';
    if (!cur || !targetSrc || audioEl.error || isSilentWavUrl(audioEl.src) || (!cur.isLocal && isTrackUrlExpired(cur))) {
      if (resumeTime > 0) host.setPendingSeekTime(resumeTime);
      void ensurePlay(false); return;
    }
    if (platform.isIOS && (needsReloadOnResume || audioEl.readyState < 2 || !isSameAudioSource(audioEl.src, targetSrc))) {
      needsReloadOnResume = false; flushAndBindSrc(audioEl, targetSrc);
      activeSongSrc = targetSrc; activeSongKey = curKey;
      if (resumeTime > 0) host.setPendingSeekTime(resumeTime);
    }
    const capturedSession = playSessionId;
    audioEl.play()?.then(() => {
      if (capturedSession !== playSessionId || getV11TrackKey(getCurrentActiveTrack()) !== curKey) return;
      playerStore.playing = true; host.applyPendingSeek();
      clockGuard.schedulePostResumeVerify(audioEl, resumeTime, curKey, capturedSession);
      cacheMgr.warmAsync(cur);
    }).catch((err: any) => {
      if (capturedSession !== playSessionId) return;
      const kind = classifyPlayRejection(err);
      if (kind === 'abort') return;
      if (kind === 'not_allowed') { isDesired = false; playerStore.playing = false; syncPaused(audioEl, resumeTime); return; }
      hotReloadAt(resumeTime);
    });
  };

  return {
    id: 'native-cache-v11',
    mount: () => { clockGuard.startMonitor(); },
    destroy: () => {
      playSessionId++; clockGuard.clearPostResumeVerify(); clockGuard.stopMonitor();
      cacheMgr.clearAll(); clearStreamWatchdog(); clearActiveSource(); f3.reset(host.getAudioEl());
    },
    getDesired: () => isDesired,
    ensurePlay, pauseAudio, togglePlay,
    next: async () => {
      clockGuard.clearPostResumeVerify(); clearActiveSource(); savedPauseTime = 0;
      f3.reset(host.getAudioEl()); clearMediaSessionPosition(); cacheMgr.resetPrecacheKey();
      if (!playerStore.queue.length) return;
      playerStore.stepNext(); await ensurePlay(true);
    },
    prev: async () => {
      clockGuard.clearPostResumeVerify(); clearActiveSource(); savedPauseTime = 0;
      f3.reset(host.getAudioEl()); clearMediaSessionPosition(); cacheMgr.resetPrecacheKey();
      if (!playerStore.queue.length) return;
      playerStore.stepPrev(); await ensurePlay(true);
    },
    seekTo: (targetTime) => {
      const el = host.getAudioEl(); if (!el) return;
      savedPauseTime = targetTime;
      if (f3.isHolding()) { playerStore.curTime = targetTime; f3.updateSavedTime(targetTime); playerStore.save(); return; }
      el.currentTime = targetTime; playerStore.curTime = el.currentTime; playerStore.save();
    },
    clearQueue: () => {
      clockGuard.clearPostResumeVerify(); clearActiveSource(); savedPauseTime = 0;
      f3.reset(host.getAudioEl()); playSessionId++; isDesired = false; intentionalPause = true;
      cacheMgr.clearAll(); clearStreamWatchdog(); clearTrackStreamRetry(); playerStore.loading = false;
      const el = host.getAudioEl();
      if (el) { el.pause(); try { el.currentTime = 0; } catch {} el.removeAttribute('src'); el.load(); }
      playerStore.clearQueue(); showToast(t('player.queueCleared'), 'info');
    },
    setQueue: (tracks, optionsOrIdx = 0, maybePlaylistId) => {
      clockGuard.clearPostResumeVerify(); clearActiveSource(); savedPauseTime = 0;
      f3.reset(host.getAudioEl()); if (!tracks?.length) return;
      const targetPid = typeof optionsOrIdx === 'number' ? (maybePlaylistId ?? null) : (optionsOrIdx?.playlistId ?? null);
      if (targetPid != null && playerStore.playlistId && String(playerStore.playlistId) === String(targetPid) && playerStore.queue.length > 0) {
        showToast(playerStore.playing ? t('player.playingThisPlaylistNow') : t('player.continuePlayingThisPlaylist'), 'info', 1500);
        if (!playerStore.playing) togglePlay();
        return;
      }
      clearTrackStreamRetry(); cacheMgr.resetPrecacheKey();
      playerStore.setQueue(tracks, optionsOrIdx, maybePlaylistId);
      void ensurePlay(true);
      triggerAutoDownloadOnPlay(getCurrentActiveTrack());
    },
    onPlayIndex: (idx) => {
      clockGuard.clearPostResumeVerify(); clearActiveSource(); savedPauseTime = 0; cacheMgr.resetPrecacheKey();
      playerStore.qIndex = idx; playerStore.curTime = 0;
      const el = host.getAudioEl(); if (el) { try { el.currentTime = 0; } catch {} }
      void ensurePlay(true);
    },
    onToggleMode: () => {
      if (playerStore.togglePlayMode() === 'shuffle') showToast(t('player.shuffledNotice'), 'info', 2000);
      cacheMgr.resetPrecacheKey();
    },
    onShuffle: () => { playerStore.shuffleQueue(); cacheMgr.resetPrecacheKey(); },
    handleVisibilityChange: () => {
      const el = host.getAudioEl(); if (!el || f3.isHolding()) return;
      if (document.visibilityState === 'hidden') {
        if (el.currentTime > 0 && !isSilentWavUrl(el.src)) { playerStore.curTime = el.currentTime; savedPauseTime = el.currentTime; }
        playerStore.save();
        if (platform.isIOS && el.paused) needsReloadOnResume = true;
        return;
      }
      if (!el.paused && el.currentTime > 0 && !isSilentWavUrl(el.src)) playerStore.curTime = el.currentTime;
    },
    handleForegroundFocus: () => {},
    onAudioPlay: () => {
      const el = host.getAudioEl();
      if (f3.isHolding() || !el || isSilentWavUrl(el.src)) return;
      clearStreamWatchdog(); intentionalPause = false; isDesired = true; playerStore.playing = true;
      if (!platform.isIOS && platform.canUseAudioProcessing) audioVisualizer.attach(el);
      audioVisualizer.setPlaybackActive(true);
      host.bindMediaSessionHandlers(); updateMediaSessionPlaybackState(true);
      if (playerStore.activeTrack) {
        updateMediaSessionMetadata(playerStore.activeTrack);
        if (playerStore.activeTrack.id) recordSongPlay(playerStore.activeTrack.id);
      }
      const pending = host.getPendingSeekTime();
      updateMediaSessionPosition(el, pending && pending > 0 ? pending : el.currentTime);
    },
    onAudioPause: () => {
      const el = host.getAudioEl();
      if (f3.isHolding() || el?.ended || playerStore.loading || !el || isSilentWavUrl(el.src)) return;
      clockGuard.clearPostResumeVerify(); audioVisualizer.setPlaybackActive(false);
      const curTime = el.currentTime > 0 ? el.currentTime : (savedPauseTime || playerStore.curTime);
      savedPauseTime = curTime; playerStore.curTime = curTime; playerStore.save();
      const dur = el.duration && isFinite(el.duration) ? el.duration : playerStore.duration;
      if (playerStore.playing && !intentionalPause && !(dur > 1 && curTime >= dur - 0.8)) {
        playbackTelemetry.recordEvent('bt_disconnect_paused', 'info', `mode=native-cache-v11 at=${curTime.toFixed(1)}s`, playerStore.activeTrack);
      }
      intentionalPause = false; isDesired = false; playerStore.playing = false; needsReloadOnResume = true;
      syncPaused(el, curTime);
    },
    onAudioTimeUpdate: (e) => {
      if (f3.isHolding() || sleepTimer.checkTick(() => host.handleSleepTimerTrigger())) return;
      const a = e.currentTarget as HTMLAudioElement;
      if (isSilentWavUrl(a.src)) return;
      playerStore.curTime = a.currentTime; savedPauseTime = a.currentTime;
      if (a.duration && !isNaN(a.duration) && isFinite(a.duration)) {
        playerStore.duration = a.duration;
        if (!a.paused && getLastPositionSyncedKey() !== getCurrentTrackKey() && a.duration > 0) updateMediaSessionPosition(a);
        if (a.buffered && a.buffered.length > 0 && a.buffered.end(a.buffered.length - 1) >= a.duration - 1) cacheMgr.maybeSerialPrecacheNext();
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
      host.bindMediaSessionHandlers();
      if (!a.paused && playerStore.playing && isDesired) {
        const pending = host.getPendingSeekTime();
        updateMediaSessionPosition(a, pending && pending > 0 ? pending : a.currentTime);
      } else {
        updateMediaSessionPlaybackState(false);
      }
      void host.checkRestrictedAudio(a);
    },
    onAudioSeeked: (e) => {
      if (f3.isHolding()) return;
      const a = e.currentTarget as HTMLAudioElement;
      if (isSilentWavUrl(a.src)) return;
      savedPauseTime = a.currentTime; host.bindMediaSessionHandlers();
      if (!a.paused && playerStore.playing) updateMediaSessionPosition(a); else syncPaused(a, a.currentTime);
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
      const a = e.currentTarget as HTMLAudioElement;
      if (isSilentWavUrl(a.src)) return;
      clearStreamWatchdog(); clockGuard.clearPostResumeVerify(); clearActiveSource(); savedPauseTime = 0;
      if (sleepTimer.isEndOfTrack()) { sleepTimer.cancelTimer(); host.handleSleepTimerTrigger(); return; }
      handleTrackEndedScrobble(playerStore.activeTrack, a.duration, playerStore.playlistId);
      if (playerStore.playMode === 'single') {
        playerStore.curTime = 0; playerStore.playing = true; isDesired = true;
        try { a.currentTime = 0; } catch {} a.play()?.catch(() => { void ensurePlay(true); });
      } else {
        cacheMgr.resetPrecacheKey(); playerStore.stepNext(); void ensurePlay(true);
      }
    }
  };
}
