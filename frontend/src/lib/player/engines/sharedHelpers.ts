import { getSilentWavUrl } from 'pwa-audio-player';
import { platform } from '../../platform';
import type { Track } from '../../types';
import { getF3TimeoutMinutes } from '../iosF3KeepAlive';
import { updateMediaSessionMetadata, updateMediaSessionPlaybackState } from '../mediaSession';

export function isSilentWavUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const silent = getSilentWavUrl();
  return Boolean(silent && url === silent);
}

export function applySafeSeek(audioEl: HTMLAudioElement, targetTime: number, onDone?: () => void): void {
  if (!audioEl || targetTime <= 0) {
    onDone?.();
    return;
  }
  const doSeek = () => {
    try {
      const dur = audioEl.duration;
      if (!dur || isNaN(dur) || !isFinite(dur) || targetTime < dur) {
        audioEl.currentTime = targetTime;
      }
    } catch {
      // Ignore seek error while element is transitioning
    }
    onDone?.();
  };
  if (audioEl.readyState >= 1 && audioEl.duration > 0) {
    setTimeout(doSeek, 50);
  } else {
    const onMeta = () => {
      audioEl.removeEventListener('loadedmetadata', onMeta);
      setTimeout(doSeek, 50);
    };
    audioEl.addEventListener('loadedmetadata', onMeta);
  }
}

export function applyTripleLock(track: Track | null, duration: number, position: number): void {
  updateMediaSessionPlaybackState(false);
  if (track) updateMediaSessionMetadata(track);
  if (typeof navigator !== 'undefined' && 'mediaSession' in navigator && 'setPositionState' in navigator.mediaSession) {
    try {
      if (duration > 0 && isFinite(duration)) {
        navigator.mediaSession.setPositionState({
          duration,
          playbackRate: 1,
          position: Math.min(Math.max(0, position), duration)
        });
      }
    } catch {
      // Ignore position lock errors
    }
  }
}

export interface LocalF3Keeper {
  isHolding: () => boolean;
  getSavedTime: () => number;
  getSavedSrc: () => string;
  handlePause: (
    track: Track | null,
    curTime: number,
    duration: number,
    currentSrc: string,
    onFlipResume?: () => void
  ) => boolean;
  handleResume: (onPlaySuccess?: () => void, overrideSrc?: string) => boolean;
  updateSavedTime: (newTime: number) => void;
  reset: (audioEl?: HTMLAudioElement | null) => void;
}

/**
 * Fixed local iOS F3 single-element silent-hold keeper.
 * CRITICAL FIX: Rejects takeover ONLY when currentSrc equals the 2s silent WAV URL,
 * NEVER rejecting song `blob:` URLs — so cached Blob tracks stay 100% protected by F3
 * and resume directly from memory Blob with 0 network requests.
 */
export function createLocalF3Keeper(getAudioEl: () => HTMLAudioElement | null): LocalF3Keeper {
  let holding = false;
  let savedTime = 0;
  let savedDuration = 0;
  let savedSrc = '';
  let savedTrack: Track | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timeoutTimer !== null) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
  };

  const reset = (explicitAudio?: HTMLAudioElement | null) => {
    clearTimer();
    holding = false;
    savedTime = 0;
    savedDuration = 0;
    savedSrc = '';
    savedTrack = null;
    const el = explicitAudio ?? getAudioEl();
    if (el) {
      try {
        el.loop = false;
      } catch {
        // Ignore loop reset errors
      }
    }
  };

  const handleResume = (onPlaySuccess?: () => void, overrideSrc?: string): boolean => {
    const audioEl = getAudioEl();
    if (!holding || !audioEl) return false;
    clearTimer();
    const targetTime = savedTime;
    const songSrc = overrideSrc || savedSrc;
    const track = savedTrack;
    holding = false;
    savedSrc = '';
    audioEl.loop = false;
    if (!songSrc || songSrc === window.location.href || isSilentWavUrl(songSrc)) return false;

    audioEl.src = songSrc;
    const p = audioEl.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        updateMediaSessionPlaybackState(true);
        if (track) updateMediaSessionMetadata(track);
        applySafeSeek(audioEl, targetTime, () => onPlaySuccess?.());
      }).catch(() => {
        holding = false;
        audioEl.loop = false;
      });
    } else {
      updateMediaSessionPlaybackState(true);
      applySafeSeek(audioEl, targetTime, () => onPlaySuccess?.());
    }
    return true;
  };

  const handlePause = (
    track: Track | null,
    curTime: number,
    duration: number,
    currentSrc: string,
    onFlipResume?: () => void
  ): boolean => {
    const audioEl = getAudioEl();
    if (!platform.isIOS || !audioEl) return false;

    if (holding) {
      const ok = handleResume(onFlipResume);
      if (ok) onFlipResume?.();
      return true;
    }

    const songUrl = currentSrc || audioEl.src;
    if (!songUrl || songUrl === window.location.href || isSilentWavUrl(songUrl)) {
      return false;
    }

    savedTime = curTime > 0 ? curTime : (audioEl.currentTime || 0);
    savedDuration = duration > 0 && isFinite(duration) ? duration : (audioEl.duration || 0);
    savedSrc = songUrl;
    savedTrack = track;
    holding = true;
    clearTimer();

    const silentUrl = getSilentWavUrl();
    if (!silentUrl) {
      reset(audioEl);
      return false;
    }

    audioEl.loop = true;
    audioEl.src = silentUrl;
    const p = audioEl.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (!holding) return;
        applyTripleLock(savedTrack, savedDuration, savedTime);
      }).catch(() => {
        reset(audioEl);
        try {
          audioEl.pause();
        } catch {
          // Ignore fallback pause error
        }
      });
    } else {
      applyTripleLock(savedTrack, savedDuration, savedTime);
    }

    const timeoutMins = getF3TimeoutMinutes();
    if (timeoutMins > 0) {
      timeoutTimer = setTimeout(() => {
        if (!holding) return;
        reset(audioEl);
        try {
          audioEl.pause();
        } catch {
          // Ignore hard pause error
        }
        updateMediaSessionPlaybackState(false);
      }, timeoutMins * 60 * 1000);
    }
    return true;
  };

  return {
    isHolding: () => holding,
    getSavedTime: () => savedTime,
    getSavedSrc: () => savedSrc,
    handlePause,
    handleResume,
    updateSavedTime: (newTime: number) => {
      if (!holding) return;
      savedTime = Math.max(0, savedDuration > 0 ? Math.min(newTime, savedDuration) : newTime);
      applyTripleLock(savedTrack, savedDuration, savedTime);
    },
    reset
  };
}

export interface AudioClockHealer {
  verifyPostResumeClock: (audioEl: HTMLAudioElement, expectedTime: number, onDeadSlot: (resumeTime: number) => void) => void;
  startMidSongMonitor: (
    getState: () => { audioEl: HTMLAudioElement | null; active: boolean; trackKey: string },
    onFreeze: (resumeTime: number) => void
  ) => void;
  stop: () => void;
  resetTrackRetries: () => void;
}

/**
 * Clock-verified CoreAudio PCM slot healer:
 * - Post-resume check (900ms): detects silent fake-progress dead slots where play() resolved but currentTime froze.
 * - Mid-song monitor (3.5s stall): triggers hot-reload + seek (max 2 retries per track).
 */
export function createAudioClockHealer(options?: {
  postResumeCheckMs?: number;
  freezeThresholdMs?: number;
  pollIntervalMs?: number;
  maxRetriesPerTrack?: number;
}): AudioClockHealer {
  const postResumeCheckMs = options?.postResumeCheckMs ?? 900;
  const freezeThresholdMs = options?.freezeThresholdMs ?? 3500;
  const pollIntervalMs = options?.pollIntervalMs ?? 1500;
  const maxRetries = options?.maxRetriesPerTrack ?? 2;

  let verifyTimer: ReturnType<typeof setTimeout> | null = null;
  let monitorTimer: ReturnType<typeof setInterval> | null = null;
  let lastTrackKey = '';
  let lastProgressTime = 0;
  let lastProgressAt = 0;
  let healAttempts = 0;

  const stopVerify = () => {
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

  return {
    verifyPostResumeClock: (audioEl, expectedTime, onDeadSlot) => {
      stopVerify();
      const startSnapshot = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
      verifyTimer = setTimeout(() => {
        verifyTimer = null;
        if (!audioEl || audioEl.paused || audioEl.ended) return;
        const cur = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
        if (Math.abs(cur - startSnapshot) < 0.15) {
          onDeadSlot(expectedTime > 0 ? expectedTime : startSnapshot);
        }
      }, postResumeCheckMs);
    },
    startMidSongMonitor: (getState, onFreeze) => {
      stopMonitor();
      lastProgressAt = Date.now();
      monitorTimer = setInterval(() => {
        const { audioEl, active, trackKey } = getState();
        const now = Date.now();
        if (trackKey !== lastTrackKey) {
          lastTrackKey = trackKey;
          lastProgressAt = now;
          lastProgressTime = audioEl && Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
          healAttempts = 0;
          return;
        }
        if (!active || !audioEl || audioEl.paused || audioEl.ended) {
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
        if (healAttempts < maxRetries && now - lastProgressAt >= freezeThresholdMs) {
          healAttempts += 1;
          lastProgressAt = now;
          onFreeze(cur);
        }
      }, pollIntervalMs);
    },
    stop: () => {
      stopVerify();
      stopMonitor();
    },
    resetTrackRetries: () => {
      healAttempts = 0;
      lastProgressAt = Date.now();
    }
  };
}

export interface DisconnectClassifier {
  mount: () => void;
  destroy: () => void;
  cancel: () => void;
  classifyUnexpectedPause: (
    audioEl: HTMLAudioElement,
    savedSrc: string,
    savedTime: number,
    callbacks: {
      onBluetoothDisconnect: () => void;
      onSystemInterruption: () => void;
      onInterruptionEnded: (savedSrc: string, savedTime: number) => void;
    }
  ) => void;
}

const INTERRUPTION_WAIT_DELAYS_MS = [1200, 2500, 4200, 6500, 10000, 15000, 22000, 30000];

/**
 * Distinguishes Bluetooth/car exit disconnect (must stay paused, zero speaker blast)
 * from genuine AVAudioSession interruptions (call / Siri / exclusive navigation)
 * using `devicechange` + a +120ms 0-amplitude silent WAV probe.
 */
export function createDisconnectClassifier(): DisconnectClassifier {
  let lastDeviceChangeAt = 0;
  let probeTimer: ReturnType<typeof setTimeout> | null = null;
  let waitTimers: ReturnType<typeof setTimeout>[] = [];
  let activeSession = 0;
  let deviceChangeHandler: (() => void) | null = null;

  const cancel = () => {
    activeSession += 1;
    if (probeTimer !== null) {
      clearTimeout(probeTimer);
      probeTimer = null;
    }
    waitTimers.forEach((id) => clearTimeout(id));
    waitTimers = [];
  };

  return {
    mount: () => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener) return;
      deviceChangeHandler = () => {
        lastDeviceChangeAt = Date.now();
        // If a device disconnects mid-interruption, abort auto-resume immediately to prevent speaker blast
        cancel();
      };
      navigator.mediaDevices.addEventListener('devicechange', deviceChangeHandler);
    },
    destroy: () => {
      cancel();
      if (deviceChangeHandler && typeof navigator !== 'undefined' && navigator.mediaDevices?.removeEventListener) {
        navigator.mediaDevices.removeEventListener('devicechange', deviceChangeHandler);
      }
      deviceChangeHandler = null;
    },
    cancel,
    classifyUnexpectedPause: (audioEl, savedSrc, savedTime, callbacks) => {
      cancel();
      const session = activeSession;
      if (Date.now() - lastDeviceChangeAt < 2000) {
        callbacks.onBluetoothDisconnect();
        return;
      }

      const pauseStartedAt = Date.now();
      probeTimer = setTimeout(() => {
        probeTimer = null;
        if (session !== activeSession || !audioEl) return;
        if (Date.now() - lastDeviceChangeAt < 2000 || lastDeviceChangeAt >= pauseStartedAt) {
          callbacks.onBluetoothDisconnect();
          return;
        }
        const silentUrl = getSilentWavUrl();
        if (!silentUrl) {
          callbacks.onBluetoothDisconnect();
          return;
        }

        const prevSrc = audioEl.src;
        const prevLoop = audioEl.loop;
        audioEl.loop = false;
        audioEl.src = silentUrl;
        const p = audioEl.play();
        if (!p || typeof p.then !== 'function') {
          audioEl.pause();
          audioEl.src = prevSrc;
          audioEl.loop = prevLoop;
          callbacks.onBluetoothDisconnect();
          return;
        }

        p.then(() => {
          // 0-dB silent probe RESOLVED -> no OS interruption holding audio session -> BT disconnect!
          if (session !== activeSession) return;
          try {
            audioEl.pause();
          } catch {
            // Ignore pause error
          }
          audioEl.src = savedSrc || prevSrc;
          audioEl.loop = false;
          callbacks.onBluetoothDisconnect();
        }).catch((err: any) => {
          if (session !== activeSession) return;
          if (err?.name !== 'NotAllowedError') {
            audioEl.src = savedSrc || prevSrc;
            audioEl.loop = false;
            callbacks.onBluetoothDisconnect();
            return;
          }
          // NotAllowedError confirms genuine OS interruption (Call / Siri / Nav)
          callbacks.onSystemInterruption();
          INTERRUPTION_WAIT_DELAYS_MS.forEach((delay) => {
            const tId = setTimeout(() => {
              if (session !== activeSession || Date.now() - lastDeviceChangeAt < 2000) {
                cancel();
                return;
              }
              const testProbe = getSilentWavUrl();
              if (!testProbe) return;
              audioEl.loop = false;
              audioEl.src = testProbe;
              audioEl.play()?.then(() => {
                if (session !== activeSession) return;
                cancel();
                callbacks.onInterruptionEnded(savedSrc, savedTime);
              }).catch(() => {
                // Still interrupted, wait for next probe
              });
            }, delay);
            waitTimers.push(tId);
          });
        });
      }, 120);
    }
  };
}

export function holdSilentTransition(audioEl: HTMLAudioElement | null): void {
  if (!audioEl || !platform.isIOS) {
    try {
      audioEl?.pause();
    } catch {
      // Ignore pause error
    }
    return;
  }
  const silentUrl = getSilentWavUrl();
  if (!silentUrl) return;
  try {
    audioEl.loop = true;
    audioEl.src = silentUrl;
    audioEl.play()?.catch(() => {});
  } catch {
    // Ignore transition error
  }
}
