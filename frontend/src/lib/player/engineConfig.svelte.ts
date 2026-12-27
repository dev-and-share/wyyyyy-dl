export type PlaybackEngineMode = 'native-cache-v11' | 'native-cache' | 'os-direct' | 'clean-a2dp' | 'legacy-f3';

export const PLAYBACK_ENGINE_MODE_KEY = 'wyy_playback_engine_mode';
export const DEFAULT_PLAYBACK_ENGINE_MODE: PlaybackEngineMode = 'legacy-f3';

const VALID_MODES = new Set<PlaybackEngineMode>([
  'native-cache-v11',
  'native-cache',
  'os-direct',
  'clean-a2dp',
  'legacy-f3'
]);

function loadInitialMode(): PlaybackEngineMode {
  if (typeof localStorage === 'undefined') return DEFAULT_PLAYBACK_ENGINE_MODE;
  try {
    const raw = localStorage.getItem(PLAYBACK_ENGINE_MODE_KEY) as PlaybackEngineMode | null;
    if (raw && VALID_MODES.has(raw)) return raw;
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_PLAYBACK_ENGINE_MODE;
}

export const playbackEngineConfig = $state<{ mode: PlaybackEngineMode }>({
  mode: loadInitialMode()
});

export function getPlaybackEngineMode(): PlaybackEngineMode {
  return playbackEngineConfig.mode;
}

export function setPlaybackEngineMode(mode: PlaybackEngineMode): void {
  if (!VALID_MODES.has(mode)) return;
  const prev = playbackEngineConfig.mode;
  playbackEngineConfig.mode = mode;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(PLAYBACK_ENGINE_MODE_KEY, mode);
    } catch {
      // Ignore storage write errors
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && prev !== mode) {
    try {
      window.dispatchEvent(
        new CustomEvent('wyy:engine-mode-changed', {
          detail: { mode, prev }
        })
      );
    } catch {
      // Ignore event errors
    }
  }
}
