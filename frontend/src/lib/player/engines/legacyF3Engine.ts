import { showToast } from '../../toast.svelte';
import { t } from '../../i18n';
import { platform } from '../../platform';
import type { Track } from '../../types';
import {
  resolveTrackUrl, preloadSurroundingTracks, isSameAudioSource,
  computeNextTrackOnSkip, isTrackUrlExpired, shouldClearStaleTrackUrl,
  interruptionController, triggerAutoDownloadOnPlay
} from '../playerHelper';
import {
  updateMediaSessionMetadata, updateMediaSessionPlaybackState,
  updateMediaSessionPosition, clearMediaSessionPosition,
  getLastPositionSyncedKey, getCurrentTrackKey
} from '../mediaSession';
import { playerStore, type SetQueueOptions } from '../playerStore.svelte';
import { handleTrackPlayback, resetTrackPlayback } from '../../pwaCache.svelte';
import {
  isIosF3Holding, handleIosF3Pause, handleIosF3Resume,
  resetIosF3State, updateIosF3SavedTime, holdTransitionKeepAlive
} from '../../iosF3KeepAlive';
import { playbackTelemetry } from '../playbackTelemetry.svelte';
import { sleepTimer } from '../sleepTimer.svelte';
import { audioVisualizer } from '../audioVisualizer.svelte';
import { checkAndTriggerAutoArchive } from '../autoArchive';
import { handleTrackEndedScrobble } from '../scrobble';
import {
  canRetryTrackStream, markTrackStreamRetried, clearTrackStreamRetry,
  clearStreamWatchdog, classifyPlayRejection, bindAndPlayWithWatchdog
} from 'pwa-audio-player';
import { getPreloadedTrackBlobUrl, isPreloadedBlobUrlForTrack, clearPreloadedTrackBlob } from '../nextTrackPrecache';
import type { PlaybackCoreEngine, PlaybackEngineHost } from './types';

/**
 * Mode 4: Classic Original F3 Engine
 * Exact extraction of the existing GlobalAudioPlayer playback pipeline
 * with zero behavioral changes for full backward compatibility.
 */
export function createLegacyF3Engine(host: PlaybackEngineHost): PlaybackCoreEngine {
  let needsReloadOnResume = false;
  let isPlaybackDesired = false;
  let playSessionId = 0;
  let consecutiveSkipCount = 0;

  const advanceToNextTrack = (track: Track, reason: string, isTrial = false): boolean => {
    const audioEl = host.getAudioEl();
    resetIosF3State(audioEl);
    const res = computeNextTrackOnSkip(track, reason, consecutiveSkipCount, isTrial);
    consecutiveSkipCount = res.nextCount;
    if (!res.hasNext) {
      isPlaybackDesired = false;
      if (audioEl) {
        interruptionController.markIntentionalPause();
        interruptionController.cancelRecovery();
        audioEl.pause();
        updateMediaSessionPlaybackState(false);
      }
    }
    return res.hasNext;
  };

  const handleStreamFailure = (track: Track, session: number, reason = t('player.audioStreamFailed')) => {
    if (session !== playSessionId) return;
    const audioEl = host.getAudioEl();
    clearStreamWatchdog();
    playbackTelemetry.recordStreamFailure(track, reason);
    if (audioEl?.src && isPreloadedBlobUrlForTrack(audioEl.src, track)) clearPreloadedTrackBlob();
    if (!track.isLocal && canRetryTrackStream(track)) {
      markTrackStreamRetried(track); track.url = ''; track.unplayable = false; void ensurePlay(true); return;
    }
    track.unplayable = true; track.unplayableReason = reason;
    if (advanceToNextTrack(track, reason, false)) void ensurePlay(true);
  };

  const handlePlayRejection = (err: any, onStreamError: () => void) => {
    const kind = classifyPlayRejection(err);
    if (kind === 'abort') return;
    playbackTelemetry.recordPlayRejection(kind, err, playerStore.activeTrack);
    if (kind === 'not_allowed') {
      isPlaybackDesired = false;
      playerStore.playing = false;
      updateMediaSessionPlaybackState(false);
      return;
    }
    onStreamError();
  };

  const bindAndStartAudio = (track: Track, url: string, session: number, resetTime: boolean) => {
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    playerStore.loading = false;
    const effectiveUrl = getPreloadedTrackBlobUrl(track) || url;
    bindAndPlayWithWatchdog({
      audioEl, track, url: effectiveUrl, session, getCurrentSession: () => playSessionId, resetTime,
      onMetadataSync: () => updateMediaSessionMetadata(track),
      onResetTimeApplied: () => { playerStore.curTime = 0; },
      onWatchdogTimeout: () => {
        playbackTelemetry.recordWatchdogTimeout(track);
        handleStreamFailure(track, session, t('player.networkFailed'));
      },
      onPlaySuccess: () => {
        consecutiveSkipCount = 0;
        playerStore.playing = true;
        if (resetTime) { try { audioEl.currentTime = 0; } catch {} playerStore.curTime = 0; } else { host.applyPendingSeek(); }
        preloadSurroundingTracks(playerStore.queue, playerStore.qIndex, playerStore.playMode);
      },
      onNotAllowed: () => { isPlaybackDesired = false; playerStore.playing = false; updateMediaSessionPlaybackState(false); },
      onStreamError: () => handleStreamFailure(track, session, t('player.audioStreamFailed'))
    });
  };

  const ensurePlay = async (resetTime = false): Promise<void> => {
    const currentSession = ++playSessionId;
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    resetIosF3State(audioEl);
    clearStreamWatchdog();
    interruptionController.cancelRecovery();
    interruptionController.clearIntentionalPause();
    isPlaybackDesired = true;
    needsReloadOnResume = false;
    if (resetTime) { host.setPendingSeekTime(null); clearMediaSessionPosition(); }

    while (true) {
      if (currentSession !== playSessionId) return;
      const track = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
      if (!track) { isPlaybackDesired = false; playerStore.playing = false; return; }
      const isTrial = playerStore.autoSkipTrial && !track.isLocal && track.freeTrial === true && !track.allowTrial;
      if (isTrial || track.unplayable === true) {
        const reason = isTrial ? t('player.isTrialClip') : (track.unplayableReason || t('player.regionOrCopyrightRestricted'));
        if (!advanceToNextTrack(track, reason, isTrial)) return;
        resetTime = true; continue;
      }
      if (shouldClearStaleTrackUrl(track, Boolean(getPreloadedTrackBlobUrl(track)))) track.url = '';
      if (track.url) { playerStore.playing = true; bindAndStartAudio(track, track.url, currentSession, resetTime); return; }

      playerStore.playing = true;
      playerStore.loading = true;
      if (resetTime) playerStore.curTime = 0;
      holdTransitionKeepAlive(audioEl);
      try {
        const url = await resolveTrackUrl(track);
        if (currentSession !== playSessionId) return;
        const isTrialAfterResolve = playerStore.autoSkipTrial && !track.isLocal && track.freeTrial === true && !track.allowTrial;
        if (isTrialAfterResolve || !url || track.unplayable) {
          track.unplayable = true;
          playerStore.loading = false;
          const reason = isTrialAfterResolve ? t('player.isTrialClip') : (track.unplayableReason || t('player.regionOrCopyrightRestricted'));
          if (!advanceToNextTrack(track, reason, isTrialAfterResolve)) return;
          resetTime = true; continue;
        }
        const active = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
        if (url && active === track) bindAndStartAudio(track, url, currentSession, resetTime);
        return;
      } finally {
        if (currentSession === playSessionId) playerStore.loading = false;
      }
    }
  };

  const pauseAudio = (isSleepTimer = false) => {
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    isPlaybackDesired = false;
    clearStreamWatchdog();
    interruptionController.markIntentionalPause();
    interruptionController.cancelRecovery();
    if (audioEl.currentTime > 0) playerStore.curTime = audioEl.currentTime;
    if (isSleepTimer) { resetIosF3State(audioEl); playerStore.playing = false; updateMediaSessionPlaybackState(false); audioEl.pause(); return; }
    if (platform.isIOS) {
      if (handleIosF3Pause(audioEl, playerStore.activeTrack, playerStore.curTime, playerStore.duration, audioEl.src, () => { playerStore.playing = true; })) {
        playerStore.playing = false; return;
      }
      if (typeof document === 'undefined' || document.visibilityState === 'hidden') needsReloadOnResume = true;
    }
    audioEl.pause();
  };

  const togglePlay = () => {
    const audioEl = host.getAudioEl();
    if (!audioEl) return;
    if (isIosF3Holding()) {
      interruptionController.cancelRecovery();
      interruptionController.clearIntentionalPause();
      isPlaybackDesired = true;
      if (handleIosF3Resume(audioEl, () => { playerStore.playing = true; preloadSurroundingTracks(playerStore.queue, playerStore.qIndex, playerStore.playMode); })) {
        playerStore.playing = true; return;
      }
    }
    if (playerStore.loading) {
      playSessionId++; playerStore.loading = false; playerStore.playing = false;
      pauseAudio(); updateMediaSessionPlaybackState(false); showToast(t('player.loadingCancelled'), 'info', 1500); return;
    }
    if (!audioEl.paused) { pauseAudio(); return; }
    interruptionController.cancelRecovery();
    interruptionController.clearIntentionalPause();
    isPlaybackDesired = true;
    const currentSrc = audioEl.src;
    const cur = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
    if (audioEl.error || !currentSrc || currentSrc === window.location.href || currentSrc.startsWith('blob:') || !cur?.url || !isSameAudioSource(currentSrc, cur.url) || (!cur.isLocal && isTrackUrlExpired(cur))) {
      void ensurePlay(false); return;
    }
    const resumeTime = audioEl.currentTime || playerStore.curTime || 0;
    if (platform.isIOS && (needsReloadOnResume || audioEl.readyState < 2)) {
      needsReloadOnResume = false;
      if (resumeTime > 0) host.setPendingSeekTime(resumeTime);
      audioEl.src = currentSrc;
    }
    audioEl.play()?.then(() => {
      playerStore.playing = true;
      host.applyPendingSeek();
      preloadSurroundingTracks(playerStore.queue, playerStore.qIndex, playerStore.playMode);
    }).catch((err: any) => handlePlayRejection(err, () => {
      if (resumeTime > 0) host.setPendingSeekTime(resumeTime);
      audioEl.src = currentSrc;
      void ensurePlay(false);
    }));
  };

  const next = async () => {
    const audioEl = host.getAudioEl();
    resetIosF3State(audioEl);
    clearMediaSessionPosition();
    if (playerStore.queue.length === 0) return;
    resetTrackPlayback();
    const nextIdx = playerStore.getNextTrackIndex();
    if ((nextIdx < 0 || nextIdx === playerStore.qIndex) && playerStore.autoSkipTrial && !playerStore.activeTrack?.isLocal && (playerStore.activeTrack as any)?.freeTrial === true && !(playerStore.activeTrack as any)?.allowTrial) {
      playerStore.playing = false;
      if (audioEl) { audioEl.pause(); try { audioEl.currentTime = 0; } catch {} }
      showToast(t('player.noMoreCompleteTracksToPlay'), 'info', 2000);
      return;
    }
    playerStore.stepNext();
    await ensurePlay(true);
  };

  const prev = async () => {
    resetIosF3State(host.getAudioEl());
    clearMediaSessionPosition();
    if (playerStore.queue.length === 0) return;
    resetTrackPlayback();
    playerStore.stepPrev();
    await ensurePlay(true);
  };

  const tryForegroundResume = () => interruptionController.executeForegroundResume({
    audioEl: host.getAudioEl(),
    track: playerStore.queue[playerStore.qIndex] || playerStore.activeTrack,
    curTime: playerStore.curTime,
    needsReload: needsReloadOnResume,
    onPendingSeek: (time) => host.setPendingSeekTime(time),
    onClearedReload: () => { needsReloadOnResume = false; },
    onRecovered: () => {
      playbackTelemetry.recordInterruptionRecovery('recovered');
      isPlaybackDesired = true;
      playerStore.playing = true;
      host.applyPendingSeek();
      updateMediaSessionPlaybackState(true);
      updateMediaSessionPosition(host.getAudioEl());
    },
    onFallbackPlay: () => { void ensurePlay(false); }
  });

  return {
    id: 'legacy-f3',
    mount: () => {},
    destroy: () => {
      playSessionId++;
      clearStreamWatchdog();
      interruptionController.cancelRecovery();
      interruptionController.clearIntentionalPause();
      resetIosF3State(host.getAudioEl());
    },
    getDesired: () => isPlaybackDesired,
    ensurePlay, pauseAudio, togglePlay, next, prev,
    seekTo: (targetTime: number) => {
      const audioEl = host.getAudioEl(); if (!audioEl) return;
      if (isIosF3Holding()) { playerStore.curTime = targetTime; updateIosF3SavedTime(targetTime); playerStore.save(); return; }
      audioEl.currentTime = targetTime;
      playerStore.curTime = audioEl.currentTime;
      playerStore.save();
    },
    clearQueue: () => {
      const audioEl = host.getAudioEl();
      resetIosF3State(audioEl); playSessionId++; isPlaybackDesired = false; clearPreloadedTrackBlob();
      clearStreamWatchdog(); interruptionController.markIntentionalPause(); interruptionController.cancelRecovery(); clearTrackStreamRetry();
      playerStore.loading = false;
      if (audioEl) { audioEl.pause(); try { audioEl.currentTime = 0; } catch {} audioEl.removeAttribute('src'); audioEl.load(); }
      playerStore.clearQueue();
      showToast(t('player.queueCleared'), 'info');
    },
    setQueue: (tracks: Track[], optionsOrIdx: number | SetQueueOptions = 0, maybePlaylistId?: string | number | null) => {
      resetIosF3State(host.getAudioEl());
      if (!tracks || !tracks.length) return;
      const targetPlaylistId = typeof optionsOrIdx === 'number' ? (maybePlaylistId ?? null) : (optionsOrIdx?.playlistId ?? null);
      if (targetPlaylistId != null && playerStore.playlistId && String(playerStore.playlistId) === String(targetPlaylistId) && playerStore.queue.length > 0) {
        showToast(playerStore.playing ? t('player.playingThisPlaylistNow') : t('player.continuePlayingThisPlaylist'), 'info', 1500);
        if (!playerStore.playing) togglePlay();
        return;
      }
      clearTrackStreamRetry();
      playerStore.setQueue(tracks, optionsOrIdx, maybePlaylistId);
      preloadSurroundingTracks(playerStore.queue, playerStore.qIndex, playerStore.playMode);
      void ensurePlay(true);
      triggerAutoDownloadOnPlay(playerStore.queue[playerStore.qIndex] || playerStore.activeTrack);
    },
    onPlayIndex: (idx: number) => {
      playerStore.qIndex = idx; playerStore.curTime = 0;
      const audioEl = host.getAudioEl();
      if (audioEl) { try { audioEl.currentTime = 0; } catch {} }
      void ensurePlay(true);
    },
    onToggleMode: () => {
      if (playerStore.togglePlayMode() === 'shuffle') showToast(t('player.shuffledNotice'), 'info', 2000);
      preloadSurroundingTracks(playerStore.queue, playerStore.qIndex, playerStore.playMode);
    },
    onShuffle: () => {
      playerStore.shuffleQueue();
      preloadSurroundingTracks(playerStore.queue, playerStore.qIndex, playerStore.playMode);
    },
    handleVisibilityChange: () => {
      const audioEl = host.getAudioEl();
      if (!audioEl || isIosF3Holding()) return;
      if (document.visibilityState === 'hidden') {
        if (audioEl.currentTime > 0) playerStore.curTime = audioEl.currentTime;
        playerStore.save();
        if (platform.isIOS && audioEl.paused) needsReloadOnResume = true;
        return;
      }
      if (interruptionController.isInterrupted()) { tryForegroundResume(); return; }
      if (!audioEl.paused && audioEl.currentTime > 0) playerStore.curTime = audioEl.currentTime;
    },
    handleForegroundFocus: tryForegroundResume,
    onAudioPlay: () => {
      if (isIosF3Holding()) return;
      clearStreamWatchdog();
      interruptionController.clearIntentionalPause();
      const audioEl = host.getAudioEl();
      interruptionController.consumePendingResumePosition(audioEl, playerStore.activeTrack?.id);
      isPlaybackDesired = true;
      playerStore.playing = true;
      if (audioEl) {
        if (!platform.isIOS && platform.canUseAudioProcessing) audioVisualizer.attach(audioEl);
        audioVisualizer.setPlaybackActive(true);
      }
      host.bindMediaSessionHandlers();
      updateMediaSessionPlaybackState(true);
      if (playerStore.activeTrack) {
        updateMediaSessionMetadata(playerStore.activeTrack);
        handleTrackPlayback(playerStore.activeTrack, () => playerStore.playing);
      }
      updateMediaSessionPosition(audioEl);
      preloadSurroundingTracks(playerStore.queue, playerStore.qIndex, playerStore.playMode);
    },
    onAudioPause: () => {
      const audioEl = host.getAudioEl();
      if (isIosF3Holding() || audioEl?.ended || playerStore.loading || !audioEl) return;
      audioVisualizer.setPlaybackActive(false);
      if (audioEl.currentTime > 0) { playerStore.curTime = audioEl.currentTime; playerStore.save(); }
      const wasPlaying = playerStore.playing;
      playerStore.playing = false;
      interruptionController.dispatchPauseEvent({
        audioEl, wasPlaying, curTime: playerStore.curTime, duration: playerStore.duration, trackId: playerStore.activeTrack?.id,
        onSyncPaused: () => { updateMediaSessionPlaybackState(false); updateMediaSessionPosition(audioEl); },
        onRecovered: () => { playbackTelemetry.recordInterruptionRecovery('recovered'); isPlaybackDesired = true; playerStore.playing = true; updateMediaSessionPlaybackState(true); updateMediaSessionPosition(audioEl); },
        onGiveUp: () => { playbackTelemetry.recordInterruptionRecovery('give_up'); isPlaybackDesired = false; playerStore.playing = false; updateMediaSessionPlaybackState(false); updateMediaSessionPosition(audioEl); needsReloadOnResume = true; }
      });
    },
    onAudioTimeUpdate: (e: Event) => {
      if (isIosF3Holding() || sleepTimer.checkTick(() => host.handleSleepTimerTrigger())) return;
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
    onAudioLoadedMetadata: (e: Event) => {
      if (isIosF3Holding()) return;
      const a = e.currentTarget as HTMLAudioElement;
      if (a.duration && !isNaN(a.duration) && isFinite(a.duration)) playerStore.duration = a.duration;
      host.bindMediaSessionHandlers();
      updateMediaSessionPosition(a);
      void host.checkRestrictedAudio(a);
    },
    onAudioSeeked: (e: Event) => {
      if (isIosF3Holding()) return;
      const a = e.currentTarget as HTMLAudioElement;
      host.bindMediaSessionHandlers();
      updateMediaSessionPosition(a);
      host.syncLyricMetadata(a.currentTime, true);
    },
    onAudioError: () => {
      if (isIosF3Holding()) return;
      const audioEl = host.getAudioEl();
      console.warn('[Player] Native audio stream load failed:', audioEl?.error);
      const cur = playerStore.activeTrack;
      const isBlobMatch = Boolean(audioEl?.src && cur && isPreloadedBlobUrlForTrack(audioEl.src, cur));
      if (cur?.url && audioEl?.src && (isSameAudioSource(audioEl.src, cur.url) || isBlobMatch) && (playerStore.playing || isPlaybackDesired)) {
        if (isBlobMatch) clearPreloadedTrackBlob();
        handleStreamFailure(cur, playSessionId, t('player.audioStreamFailed'));
      } else if (!cur || !playerStore.playing) {
        playerStore.playing = false;
      }
    },
    onAudioEnded: (e: Event) => {
      if (isIosF3Holding()) return;
      interruptionController.cancelRecovery();
      clearStreamWatchdog();
      if (sleepTimer.isEndOfTrack()) { sleepTimer.cancelTimer(); host.handleSleepTimerTrigger(); return; }
      resetTrackPlayback();
      const a = e.currentTarget as HTMLAudioElement;
      const onPlayErr = (err: any) => handlePlayRejection(err, () => {
        if (playerStore.activeTrack) handleStreamFailure(playerStore.activeTrack, playSessionId, t('player.audioStreamFailed'));
      });
      if (a.currentTime < 3 && a.duration > 10) {
        console.warn('[Player] Audio stream interrupted prematurely, attempting reconnect');
        try { a.load(); a.play().catch(onPlayErr); return; } catch {}
      }
      handleTrackEndedScrobble(playerStore.activeTrack, a.duration, playerStore.playlistId);
      if (playerStore.playMode === 'single') {
        playerStore.curTime = 0; playerStore.playing = true; isPlaybackDesired = true;
        try { a.currentTime = 0; } catch {} a.play().catch(onPlayErr);
      } else {
        void next();
      }
    }
  };
}
