import { showToast } from '../../toast.svelte';
import { t } from '../../i18n';
import { platform } from '../../platform';
import type { Track } from '../../types';
import { isForceOffline } from '../../forceOffline.svelte';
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
import { recordSongPlay } from '../../library/pwaCache.svelte';
import {
  canRetryTrackStream, markTrackStreamRetried, clearTrackStreamRetry,
  clearStreamWatchdog, classifyPlayRejection, bindAndPlayWithWatchdog
} from 'pwa-audio-player';
import type { PlaybackCoreEngine, PlaybackEngineHost } from './types';
import { createAudioClockHealer, applySafeSeek } from './sharedHelpers';

const ONLINE_PREFERRED_LEVEL = 'exhigh';
const HOT_REBIND_PAUSE_THRESHOLD_MS = 2500;

/**
 * Mode 3: Clean Bluetooth A2DP Hot-Rebind
 * - Preserves Tesla/lockscreen dynamic lyrics in ALL situations.
 * - ZERO 2s silent WAV (never emits silent audio on pause or track switch transition).
 * - STRICT Disconnect-Stop: ZERO background auto-play timers on unexpected OS `onpause`.
 * - Hot PCM slot rebind on resume when paused >= 2.5s or readyState < 2 (avoids WebKit dead slot).
 * - Clock-verified mid-song freeze monitor (3.5s) + lightweight URL string pre-resolution (`exhigh`).
 */
export function createCleanA2dpEngine(host: PlaybackEngineHost): PlaybackCoreEngine {
  const healer = createAudioClockHealer({ postResumeCheckMs: 900, freezeThresholdMs: 3500 });
  let isDesired = false;
  let playSessionId = 0;
  let consecutiveSkipCount = 0;
  let pausedAt = 0;
  let savedPauseTime = 0;
  let activeSongSrc = '';

  const preResolveUrlsOnly = () => {
    if (isForceOffline() || playerStore.queue.length <= 1) return;
    const nextTr = playerStore.getNextTrack();
    if (nextTr && (!nextTr.url || (!nextTr.isLocal && isTrackUrlExpired(nextTr))) && !nextTr.unplayable) {
      if (nextTr.url && !nextTr.isLocal) nextTr.url = '';
      resolveTrackUrl(nextTr, { preferredLevel: ONLINE_PREFERRED_LEVEL }).catch(() => {});
    }
    const prevTr = playerStore.getPrevTrack();
    if (prevTr && prevTr !== nextTr && (!prevTr.url || (!prevTr.isLocal && isTrackUrlExpired(prevTr))) && !prevTr.unplayable) {
      if (prevTr.url && !prevTr.isLocal) prevTr.url = '';
      resolveTrackUrl(prevTr, { preferredLevel: ONLINE_PREFERRED_LEVEL }).catch(() => {});
    }
  };

  const hotReloadAt = (resumeTime: number) => {
    const audioEl = host.getAudioEl();
    const tr = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
    if (!audioEl || !tr) return;
    const src = activeSongSrc || tr.url;
    if (!src) { void ensurePlay(false); return; }
    playbackTelemetry.recordEvent('pcm_hot_reload', 'warn', `mode=clean-a2dp at=${resumeTime.toFixed(1)}s`, tr);
    audioEl.loop = false;
    audioEl.src = src;
    activeSongSrc = src;
    audioEl.play()?.then(() => {
      isDesired = true;
      pausedAt = 0;
      playerStore.playing = true;
      updateMediaSessionPlaybackState(true);
      applySafeSeek(audioEl, resumeTime, () => updateMediaSessionPosition(audioEl));
    }).catch(() => { void ensurePlay(false); });
  };

  const advanceToNextTrack = (track: Track, reason: string, isTrial = false): boolean => {
    const res = computeNextTrackOnSkip(track, reason, consecutiveSkipCount, isTrial);
    consecutiveSkipCount = res.nextCount;
    if (!res.hasNext) {
      isDesired = false;
      const el = host.getAudioEl();
      if (el) { el.pause(); updateMediaSessionPlaybackState(false); }
    }
    return res.hasNext;
  };

  const handleStreamFailure = (track: Track, session: number, reason = t('player.audioStreamFailed')) => {
    if (session !== playSessionId) return;
    clearStreamWatchdog();
    playbackTelemetry.recordStreamFailure(track, reason);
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
    pausedAt = 0;
    bindAndPlayWithWatchdog({
      audioEl, track, url, session, getCurrentSession: () => playSessionId, resetTime,
      onMetadataSync: () => updateMediaSessionMetadata(track),
      onResetTimeApplied: () => { playerStore.curTime = 0; },
      onWatchdogTimeout: () => { playbackTelemetry.recordWatchdogTimeout(track); handleStreamFailure(track, session, t('player.networkFailed')); },
      onPlaySuccess: () => {
        consecutiveSkipCount = 0; playerStore.playing = true;
        if (resetTime) { try { audioEl.currentTime = 0; } catch {} playerStore.curTime = 0; } else { host.applyPendingSeek(); }
        preResolveUrlsOnly();
      },
      onNotAllowed: () => { isDesired = false; playerStore.playing = false; updateMediaSessionPlaybackState(false); },
      onStreamError: () => handleStreamFailure(track, session, t('player.audioStreamFailed'))
    });
  };

  const ensurePlay = async (resetTime = false): Promise<void> => {
    const session = ++playSessionId;
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    clearStreamWatchdog();
    isDesired = true; pausedAt = 0; healer.resetTrackRetries();
    audioEl.loop = false;
    if (resetTime) { host.setPendingSeekTime(null); savedPauseTime = 0; clearMediaSessionPosition(); }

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
      if (shouldClearStaleTrackUrl(track, false)) track.url = '';
      if (track.url) { playerStore.playing = true; bindAndStart(track, track.url, session, resetTime); return; }

      // Zero silent WAV: simply pause old audio while resolving URL
      try { audioEl.pause(); } catch {}
      playerStore.playing = true; playerStore.loading = true;
      if (resetTime) playerStore.curTime = 0;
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

  const pauseAudio = (_isSleepTimer = false) => {
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    isDesired = false; clearStreamWatchdog();
    const cur = audioEl.currentTime > 0 ? audioEl.currentTime : playerStore.curTime;
    savedPauseTime = cur;
    playerStore.curTime = cur;
    pausedAt = Date.now();
    playerStore.playing = false;
    audioEl.loop = false;
    audioEl.pause();
    updateMediaSessionPlaybackState(false);
    updateMediaSessionPosition(audioEl, cur);
  };

  const togglePlay = () => {
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    if (playerStore.loading) {
      playSessionId++; playerStore.loading = false; playerStore.playing = false;
      pauseAudio(); showToast(t('player.loadingCancelled'), 'info', 1500); return;
    }
    if (!audioEl.paused) { pauseAudio(); return; }

    isDesired = true;
    const cur = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
    if (!cur?.url || audioEl.error || (!cur.isLocal && isTrackUrlExpired(cur))) {
      void ensurePlay(false); return;
    }

    const resumeTime = savedPauseTime > 0 ? savedPauseTime : (audioEl.currentTime || playerStore.curTime || 0);
    const pauseDurationMs = pausedAt > 0 ? Date.now() - pausedAt : 0;
    const mustHotRebind =
      pauseDurationMs >= HOT_REBIND_PAUSE_THRESHOLD_MS ||
      audioEl.readyState < 2 ||
      !isSameAudioSource(audioEl.src, cur.url);

    pausedAt = 0;
    if (mustHotRebind) {
      audioEl.loop = false;
      audioEl.src = cur.url;
      activeSongSrc = cur.url;
      if (resumeTime > 0) host.setPendingSeekTime(resumeTime);
    }

    audioEl.play()?.then(() => {
      playerStore.playing = true;
      updateMediaSessionPlaybackState(true);
      if (mustHotRebind && resumeTime > 0) {
        applySafeSeek(audioEl, resumeTime, () => updateMediaSessionPosition(audioEl));
      } else {
        host.applyPendingSeek();
      }
      healer.verifyPostResumeClock(audioEl, resumeTime, hotReloadAt);
      preResolveUrlsOnly();
    }).catch((err: any) => {
      if (classifyPlayRejection(err) === 'abort') return;
      if (classifyPlayRejection(err) === 'not_allowed') { isDesired = false; playerStore.playing = false; updateMediaSessionPlaybackState(false); return; }
      hotReloadAt(resumeTime);
    });
  };

  return {
    id: 'clean-a2dp',
    mount: () => {
      healer.startMidSongMonitor(
        () => ({
          audioEl: host.getAudioEl(),
          active: isDesired && !playerStore.loading,
          trackKey: `${playerStore.activeTrack?.id ?? ''}:${playerStore.qIndex}`
        }),
        (freezeTime) => hotReloadAt(freezeTime)
      );
    },
    destroy: () => {
      playSessionId++; healer.stop(); clearStreamWatchdog();
    },
    getDesired: () => isDesired,
    ensurePlay, pauseAudio, togglePlay,
    next: async () => {
      clearMediaSessionPosition();
      if (!playerStore.queue.length) return;
      playerStore.stepNext(); await ensurePlay(true);
    },
    prev: async () => {
      clearMediaSessionPosition();
      if (!playerStore.queue.length) return;
      playerStore.stepPrev(); await ensurePlay(true);
    },
    seekTo: (targetTime) => {
      const el = host.getAudioEl(); if (!el) return;
      savedPauseTime = targetTime;
      el.currentTime = targetTime; playerStore.curTime = el.currentTime; playerStore.save();
    },
    clearQueue: () => {
      playSessionId++; isDesired = false; pausedAt = 0; savedPauseTime = 0; activeSongSrc = '';
      clearStreamWatchdog(); clearTrackStreamRetry(); playerStore.loading = false;
      const el = host.getAudioEl();
      if (el) { el.pause(); try { el.currentTime = 0; } catch {} el.removeAttribute('src'); el.load(); }
      playerStore.clearQueue(); showToast(t('player.queueCleared'), 'info');
    },
    setQueue: (tracks, optionsOrIdx = 0, maybePlaylistId) => {
      if (!tracks?.length) return;
      const targetPid = typeof optionsOrIdx === 'number' ? (maybePlaylistId ?? null) : (optionsOrIdx?.playlistId ?? null);
      if (targetPid != null && playerStore.playlistId && String(playerStore.playlistId) === String(targetPid) && playerStore.queue.length > 0) {
        showToast(playerStore.playing ? t('player.playingThisPlaylistNow') : t('player.continuePlayingThisPlaylist'), 'info', 1500);
        if (!playerStore.playing) togglePlay();
        return;
      }
      clearTrackStreamRetry();
      playerStore.setQueue(tracks, optionsOrIdx, maybePlaylistId);
      preResolveUrlsOnly();
      void ensurePlay(true);
      triggerAutoDownloadOnPlay(playerStore.queue[playerStore.qIndex] || playerStore.activeTrack);
    },
    onPlayIndex: (idx) => {
      playerStore.qIndex = idx; playerStore.curTime = 0; savedPauseTime = 0;
      const el = host.getAudioEl(); if (el) { try { el.currentTime = 0; } catch {} }
      void ensurePlay(true);
    },
    onToggleMode: () => {
      if (playerStore.togglePlayMode() === 'shuffle') showToast(t('player.shuffledNotice'), 'info', 2000);
      preResolveUrlsOnly();
    },
    onShuffle: () => { playerStore.shuffleQueue(); preResolveUrlsOnly(); },
    handleVisibilityChange: () => {
      const el = host.getAudioEl(); if (!el) return;
      if (document.visibilityState === 'hidden') {
        if (el.currentTime > 0) { playerStore.curTime = el.currentTime; savedPauseTime = el.currentTime; }
        playerStore.save();
        return;
      }
      if (!el.paused && el.currentTime > 0) playerStore.curTime = el.currentTime;
    },
    handleForegroundFocus: () => {},
    onAudioPlay: () => {
      clearStreamWatchdog(); isDesired = true; pausedAt = 0; playerStore.playing = true;
      const el = host.getAudioEl();
      if (el) { if (!platform.isIOS && platform.canUseAudioProcessing) audioVisualizer.attach(el); audioVisualizer.setPlaybackActive(true); }
      host.bindMediaSessionHandlers(); updateMediaSessionPlaybackState(true);
      if (playerStore.activeTrack) { updateMediaSessionMetadata(playerStore.activeTrack); if (playerStore.activeTrack.id) recordSongPlay(playerStore.activeTrack.id); }
      updateMediaSessionPosition(el); preResolveUrlsOnly();
    },
    onAudioPause: () => {
      const el = host.getAudioEl();
      if (el?.ended || playerStore.loading || !el) return;
      audioVisualizer.setPlaybackActive(false);
      const cur = el.currentTime > 0 ? el.currentTime : playerStore.curTime;
      savedPauseTime = cur;
      playerStore.curTime = cur;
      pausedAt = Date.now();
      playerStore.save();
      // Strict Disconnect-Stop: ZERO background auto-play timers on OS pause
      isDesired = false;
      playerStore.playing = false;
      updateMediaSessionPlaybackState(false);
      updateMediaSessionPosition(el, cur);
    },
    onAudioTimeUpdate: (e) => {
      if (sleepTimer.checkTick(() => host.handleSleepTimerTrigger())) return;
      const a = e.currentTarget as HTMLAudioElement;
      playerStore.curTime = a.currentTime;
      if (a.duration && !isNaN(a.duration) && isFinite(a.duration)) {
        playerStore.duration = a.duration;
        if (getLastPositionSyncedKey() !== getCurrentTrackKey() && a.duration > 0) updateMediaSessionPosition(a);
      }
      if (playerStore.activeTrack && playerStore.duration > 0) checkAndTriggerAutoArchive(playerStore.activeTrack, a.currentTime, playerStore.duration);
      if (playerStore.curTime > 0) { try { localStorage.setItem('wyy_player_time', String(playerStore.curTime)); } catch {} }
      host.syncLyricMetadata(a.currentTime);
    },
    onAudioLoadedMetadata: (e) => {
      const a = e.currentTarget as HTMLAudioElement;
      if (a.duration && !isNaN(a.duration) && isFinite(a.duration)) playerStore.duration = a.duration;
      host.bindMediaSessionHandlers(); updateMediaSessionPosition(a); void host.checkRestrictedAudio(a);
    },
    onAudioSeeked: (e) => {
      const a = e.currentTarget as HTMLAudioElement;
      savedPauseTime = a.currentTime;
      host.bindMediaSessionHandlers(); updateMediaSessionPosition(a);
      host.syncLyricMetadata(a.currentTime, true);
    },
    onAudioError: () => {
      const el = host.getAudioEl(); if (!el) return;
      const cur = playerStore.activeTrack;
      if (cur && (playerStore.playing || isDesired)) handleStreamFailure(cur, playSessionId, t('player.audioStreamFailed'));
    },
    onAudioEnded: (e) => {
      clearStreamWatchdog();
      if (sleepTimer.isEndOfTrack()) { sleepTimer.cancelTimer(); host.handleSleepTimerTrigger(); return; }
      const a = e.currentTarget as HTMLAudioElement;
      handleTrackEndedScrobble(playerStore.activeTrack, a.duration, playerStore.playlistId);
      if (playerStore.playMode === 'single') {
        playerStore.curTime = 0; savedPauseTime = 0; playerStore.playing = true; isDesired = true;
        try { a.currentTime = 0; } catch {} a.play()?.catch(() => { void ensurePlay(true); });
      } else {
        playerStore.stepNext(); void ensurePlay(true);
      }
    }
  };
}
