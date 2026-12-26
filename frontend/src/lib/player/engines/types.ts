import type { Track } from '../../types';
import type { SetQueueOptions } from '../playerStore.svelte';
import type { PlaybackEngineMode } from '../engineConfig.svelte';

export interface PlaybackEngineHost {
  getAudioEl: () => HTMLAudioElement | null;
  getPendingSeekTime: () => number | null;
  setPendingSeekTime: (time: number | null) => void;
  applyPendingSeek: () => void;
  syncLyricMetadata: (curTime: number, force?: boolean) => void;
  bindMediaSessionHandlers: () => void;
  checkRestrictedAudio: (audioEl: HTMLAudioElement) => Promise<void>;
  handleSleepTimerTrigger: () => void;
}

export interface PlaybackCoreEngine {
  readonly id: PlaybackEngineMode;
  mount(): void;
  destroy(): void;
  getDesired(): boolean;
  ensurePlay(resetTime?: boolean): Promise<void>;
  pauseAudio(isSleepTimer?: boolean): void;
  togglePlay(): void;
  next(): Promise<void>;
  prev(): Promise<void>;
  seekTo(targetTime: number): void;
  clearQueue(): void;
  setQueue(tracks: Track[], optionsOrIdx?: number | SetQueueOptions, maybePlaylistId?: string | number | null): void;
  onPlayIndex(index: number): void;
  onToggleMode(): void;
  onShuffle(): void;
  handleVisibilityChange(): void;
  handleForegroundFocus(): void;
  onAudioPlay(): void;
  onAudioPause(): void;
  onAudioTimeUpdate(e: Event): void;
  onAudioLoadedMetadata(e: Event): void;
  onAudioSeeked(e: Event): void;
  onAudioError(): void;
  onAudioEnded(e: Event): void;
}
