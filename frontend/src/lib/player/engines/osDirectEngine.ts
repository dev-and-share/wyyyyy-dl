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
import {
  createLocalF3Keeper, createAudioClockHealer,
  holdSilentTransition, isSilentWavUrl, applySafeSeek
} from './sharedHelpers';

const ONLINE_PREFERRED_LEVEL = 'exhigh';

/**
 * Mode 2: OS Stream Direct Pass-Through + Strict Disconnect-Stop
 * - Preserves Tesla/lockscreen dynamic lyrics in ALL situations.
 * - Delegates streaming 100% to iOS `mediaserverd` (zero JS memory Blob precaching).
 * - Lightweight URL string pre-resolution only (`exhigh` 320k for uncached online).
 * - Keeps F3 single-element keep-alive for intentional pause.
 * - STRICT anti-speaker-blast: ZERO background auto-play timers on unexpected OS `onpause`.
 */
export function createOsDirectEngine(host: PlaybackEngineHost): PlaybackCoreEngine {
  const f3 = createLocalF3Keeper(host.getAudioEl);
  const healer = createAudioClockHealer({ postResumeCheckMs: 900, freezeThresholdMs: 3500 });
  let isDesired = false;
  let needsReloadOnResume = false;
  let playSessionId = 0;
  let consecutiveSkipCount = 0;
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
    if (!src || isSilentWavUrl(src)) { void ensurePlay(false); return; }
    playbackTelemetry.recordEvent('pcm_hot_reload', 'warn', `mode=os-direct at=${resumeTime.toFixed(1)}s`, tr);
    f3.reset(audioEl);
    audioEl.loop = false;
    audioEl.src = src;
    audioEl.play()?.then(() => {
      isDesired = true;
      playerStore.playing = true;
      updateMediaSessionPlaybackState(true);
      applySafeSeek(audioEl, resumeTime, () => updateMediaSessionPosition(audioEl));
    }).catch(() => { void ensurePlay(false); });
  };

  const advanceToNextTrack = (track: Track, reason: string, isTrial = false): boolean => {
    f3.reset(host.getAudioEl());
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
    f3.reset(audioEl); clearStreamWatchdog();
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
    isDesired = false; clearStreamWatchdog();
    if (audioEl.currentTime > 0 && !f3.isHolding()) playerStore.curTime = audioEl.currentTime;
    if (isSleepTimer) { f3.reset(audioEl); playerStore.playing = false; updateMediaSessionPlaybackState(false); audioEl.pause(); return; }
    if (platform.isIOS) {
      if (f3.handlePause(playerStore.activeTrack, playerStore.curTime, playerStore.duration, activeSongSrc || audioEl.src, () => {
        isDesired = true; playerStore.playing = true;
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
      isDesired = true;
      if (f3.handleResume(() => {
        playerStore.playing = true;
        healer.verifyPostResumeClock(audioEl, playerStore.curTime, hotReloadAt);
        preResolveUrlsOnly();
      })) {
        playerStore.playing = true; return;
      }
    }
    if (playerStore.loading) {
      playSessionId++; playerStore.loading = false; playerStore.playing = false;
      pauseAudio(); updateMediaSessionPlaybackState(false); showToast(t('player.loadingCancelled'), 'info', 1500); return;
    }
    if (!audioEl.paused && !isSilentWavUrl(audioEl.src)) { pauseAudio(); return; }
    isDesired = true;
    const cur = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
    if (!cur?.url || audioEl.error || isSilentWavUrl(audioEl.src) || !isSameAudioSource(audioEl.src, cur.url) || (!cur.isLocal && isTrackUrlExpired(cur))) {
      void ensurePlay(false); return;
    }
    const resumeTime = audioEl.currentTime || playerStore.curTime || 0;
    if (platform.isIOS && (needsReloadOnResume || audioEl.readyState < 2)) {
      needsReloadOnResume = false;
      if (resumeTime > 0) host.setPendingSeekTime(resumeTime);
      audioEl.src = cur.url;
      activeSongSrc = cur.url;
    }
    audioEl.play()?.then(() => {
      playerStore.playing = true; host.applyPendingSeek();
      healer.verifyPostResumeClock(audioEl, resumeTime, hotReloadAt);
      preResolveUrlsOnly();
    }).catch((err: any) => {
      if (classifyPlayRejection(err) === 'abort') return;
      if (classifyPlayRejection(err) === 'not_allowed') { isDesired = false; playerStore.playing = false; updateMediaSessionPlaybackState(false); return; }
      hotReloadAt(resumeTime);
    });
  };

  return {
    id: 'os-direct',
    mount: () => {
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
      playSessionId++; healer.stop(); clearStreamWatchdog(); f3.reset(host.getAudioEl());
    },
    getDesired: () => isDesired,
    ensurePlay, pauseAudio, togglePlay,
    next: async () => {
      f3.reset(host.getAudioEl()); clearMediaSessionPosition();
      if (!playerStore.queue.length) return;
      playerStore.stepNext(); await ensurePlay(true);
    },
    prev: async () => {
      f3.reset(host.getAudioEl()); clearMediaSessionPosition();
      if (!playerStore.queue.length) return;
      playerStore.stepPrev(); await ensurePlay(true);
    },
    seekTo: (targetTime) => {
      const el = host.getAudioEl(); if (!el) return;
      if (f3.isHolding()) { playerStore.curTime = targetTime; f3.updateSavedTime(targetTime); playerStore.save(); return; }
      el.currentTime = targetTime; playerStore.curTime = el.currentTime; playerStore.save();
    },
    clearQueue: () => {
      f3.reset(host.getAudioEl()); playSessionId++; isDesired = false;
      clearStreamWatchdog(); clearTrackStreamRetry(); playerStore.loading = false; activeSongSrc = '';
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
      clearTrackStreamRetry();
      playerStore.setQueue(tracks, optionsOrIdx, maybePlaylistId);
      preResolveUrlsOnly();
      void ensurePlay(true);
      triggerAutoDownloadOnPlay(playerStore.queue[playerStore.qIndex] || playerStore.activeTrack);
    },
    onPlayIndex: (idx) => {
      playerStore.qIndex = idx; playerStore.curTime = 0;
      const el = host.getAudioEl(); if (el) { try { el.currentTime = 0; } catch {} }
      void ensurePlay(true);
    },
    onToggleMode: () => {
      if (playerStore.togglePlayMode() === 'shuffle') showToast(t('player.shuffledNotice'), 'info', 2000);
      preResolveUrlsOnly();
    },
    onShuffle: () => { playerStore.shuffleQueue(); preResolveUrlsOnly(); },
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
      clearStreamWatchdog(); isDesired = true; playerStore.playing = true;
      const el = host.getAudioEl();
      if (el) { if (!platform.isIOS && platform.canUseAudioProcessing) audioVisualizer.attach(el); audioVisualizer.setPlaybackActive(true); }
      host.bindMediaSessionHandlers(); updateMediaSessionPlaybackState(true);
      if (playerStore.activeTrack) { updateMediaSessionMetadata(playerStore.activeTrack); if (playerStore.activeTrack.id) recordSongPlay(playerStore.activeTrack.id); }
      updateMediaSessionPosition(el); preResolveUrlsOnly();
    },
    onAudioPause: () => {
      const el = host.getAudioEl();
      if (f3.isHolding() || el?.ended || playerStore.loading || !el) return;
      audioVisualizer.setPlaybackActive(false);
      if (el.currentTime > 0 && !isSilentWavUrl(el.src)) { playerStore.curTime = el.currentTime; playerStore.save(); }
      // Strict Disconnect-Stop: ZERO background auto-play timers on OS pause
      isDesired = false;
      playerStore.playing = false;
      needsReloadOnResume = true;
      updateMediaSessionPlaybackState(false);
      updateMediaSessionPosition(el);
    },
    onAudioTimeUpdate: (e) => {
      if (f3.isHolding() || sleepTimer.checkTick(() => host.handleSleepTimerTrigger())) return;
      const a = e.currentTarget as HTMLAudioElement;
      if (isSilentWavUrl(a.src)) return;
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
      clearStreamWatchdog();
      if (sleepTimer.isEndOfTrack()) { sleepTimer.cancelTimer(); host.handleSleepTimerTrigger(); return; }
      const a = e.currentTarget as HTMLAudioElement;
      if (isSilentWavUrl(a.src)) return;
      handleTrackEndedScrobble(playerStore.activeTrack, a.duration, playerStore.playlistId);
      if (playerStore.playMode === 'single') {
        playerStore.curTime = 0; playerStore.playing = true; isDesired = true;
        try { a.currentTime = 0; } catch {} a.play()?.catch(() => { void ensurePlay(true); });
      } else {
        playerStore.stepNext(); void ensurePlay(true);
      }
    }
  };
}
