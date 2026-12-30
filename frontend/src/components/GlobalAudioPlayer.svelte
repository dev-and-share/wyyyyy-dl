<script lang="ts">
  import { onMount } from 'svelte';
  import { showToast } from '../lib/toast.svelte';
  import {
    applySeekToAudio, parseFolderTracks, handleRestrictedAudioCheck,
    prepareTrackInUI, fetchMissingLyric, isTrackUrlExpired
  } from '../lib/playerHelper';
  import {
    setupMediaSession, updateMediaSessionMetadata, updateMediaSessionPlaybackState
  } from '../lib/mediaSession';
  import { parseLrc, getActiveLyric } from '../lib/lyricParser';
  import { playerStore, type SetQueueOptions } from '../lib/playerStore.svelte';
  import type { Track } from '../lib/types';
  import { t } from '../lib/i18n';
  import { platform } from '../lib/platform';
  import { playbackTelemetry } from '../lib/player/playbackTelemetry.svelte';
  import { appAnimationState } from '../lib/appAnimationState.svelte';
  import { createSpacebarShortcutHandler } from '../lib/player/keyboardShortcuts';
  import { playbackEngineConfig, type PlaybackEngineMode } from '../lib/player/engineConfig.svelte';
  import { createPlaybackEngine, type PlaybackCoreEngine, type PlaybackEngineHost } from '../lib/player/engines';
  import { isSilentWavUrl } from '../lib/player/engines/sharedHelpers';
  import { noteTrackPlaybackProgress, recordManualSkip, resetSkipTracker } from '../lib/player/skipRecords.svelte';

  import PlayerBar from './PlayerBar.svelte';
  import PlayerOverlays from './PlayerOverlays.svelte';

  let {
    curTrack = $bindable(null), playing = $bindable(false), setQueue = $bindable(),
    togglePlay = $bindable(() => {}), isOverlayOpen = $bindable(false), likedSet = new Set<number>(),
    onToggleLike = () => {}, onReveal = () => {}, showPeq = $bindable(false), isPlayerMinimized = $bindable(false), onSong
  } = $props<{
    curTrack?: Track | null; playing?: boolean;
    setQueue?: (tracks: Track[], optionsOrIdx?: number | SetQueueOptions, maybePlaylistId?: string | number | null) => void;
    togglePlay?: () => void; isOverlayOpen?: boolean; likedSet?: Set<number>;
    onToggleLike?: (id: any, name?: string, artist?: string, extra?: any) => void; onReveal?: (item: any) => void;
    showPeq?: boolean; isPlayerMinimized?: boolean; onSong?: (id: string) => void;
  }>();

  let showDrawer = $state(false), showLyric = $state(false), pendingSeekTime = $state<number | null>(null), audioEl: HTMLAudioElement | null = $state(null);
  let parsedLyrics = $derived(parseLrc(playerStore.activeTrack?.lyric)), lastLyricIndex = $state(-2);

  function applyPendingSeek() {
    if (!pendingSeekTime || pendingSeekTime <= 0 || !audioEl) return;
    applySeekToAudio(audioEl, pendingSeekTime);
    pendingSeekTime = null;
  }

  function syncLyricMetadata(curTime: number, force = false) {
    if (parsedLyrics.length === 0 || !playerStore.activeTrack) return;
    const active = getActiveLyric(parsedLyrics, curTime);
    if (force || active.index !== lastLyricIndex) {
      lastLyricIndex = active.index;
      updateMediaSessionMetadata(playerStore.activeTrack, active);
    }
  }

  async function checkRestrictedAudio(a: HTMLAudioElement) {
    const res = await handleRestrictedAudioCheck(a.duration, playerStore.activeTrack, playerStore.playing, a.src);
    if (!res.isRestricted) return;
    if (res.fallbackUrl && audioEl) {
      if (playerStore.activeTrack) playerStore.activeTrack.url = res.fallbackUrl;
      audioEl.src = res.fallbackUrl;
      void activeEngine.ensurePlay(true);
      return;
    }
    if (res.shouldSkip && playerStore.activeTrack) {
      showToast(`「${playerStore.activeTrack.name}」为端内受限音频(11s提示)，已自动跳过`, 'info', 2000);
      await activeEngine.next();
    }
  }

  function handleSleepTimerTrigger() {
    activeEngine.pauseAudio(true);
    showToast(t('settings.sleepTimerTriggered'), 'info', 4000);
  }

  function handleManualNext() {
    const cur = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
    recordManualSkip(cur, audioEl, playerStore.playlistId);
    void activeEngine.next();
  }

  function handleManualPrev() {
    resetSkipTracker();
    void activeEngine.prev();
  }

  function handleManualPlayIndex(idx: number) {
    if (idx !== playerStore.qIndex) {
      const cur = playerStore.queue[playerStore.qIndex] || playerStore.activeTrack;
      recordManualSkip(cur, audioEl, playerStore.playlistId);
    }
    activeEngine.onPlayIndex(idx);
  }

  function handleClearQueue() {
    resetSkipTracker();
    activeEngine.clearQueue();
  }

  function bindMediaSessionHandlers() {
    setupMediaSession({
      onPlay: () => activeEngine.togglePlay(),
      onPause: () => activeEngine.pauseAudio(),
      onPrev: handleManualPrev,
      onNext: handleManualNext
    });
  }

  const host: PlaybackEngineHost = {
    getAudioEl: () => audioEl,
    getPendingSeekTime: () => pendingSeekTime,
    setPendingSeekTime: (time) => { pendingSeekTime = time; },
    applyPendingSeek,
    syncLyricMetadata,
    bindMediaSessionHandlers,
    checkRestrictedAudio,
    handleSleepTimerTrigger
  };

  let activeEngine: PlaybackCoreEngine = createPlaybackEngine(playbackEngineConfig.mode, host);

  function switchEngine(nextMode: PlaybackEngineMode) {
    if (activeEngine.id === nextMode) return;
    const wasPlaying = playerStore.playing || activeEngine.getDesired();
    const savedTime = (audioEl && audioEl.currentTime > 0) ? audioEl.currentTime : (playerStore.curTime || 0);
    activeEngine.destroy();
    if (audioEl) {
      try { audioEl.loop = false; } catch {}
    }
    activeEngine = createPlaybackEngine(nextMode, host);
    activeEngine.mount();
    bindMediaSessionHandlers();
    playbackTelemetry.recordEvent('engine_switched', 'info', `mode=${nextMode} wasPlaying=${wasPlaying}`, playerStore.activeTrack);
    if (wasPlaying && playerStore.activeTrack) {
      if (savedTime > 0) pendingSeekTime = savedTime;
      void activeEngine.ensurePlay(false);
    } else if (!wasPlaying && audioEl) {
      updateMediaSessionPlaybackState(false);
    }
  }

  $effect(() => {
    curTrack = playerStore.activeTrack;
    playing = playerStore.playing;
    isOverlayOpen = showDrawer || showLyric || showPeq;
    if (audioEl && platform.canAdjustVolume) audioEl.volume = playerStore.vol;
    try { localStorage.setItem('wyy_player_vol', String(playerStore.vol)); } catch {}
  });
  $effect(() => {
    appAnimationState.setImmersiveOverlayOpen(showLyric);
    return () => { appAnimationState.setImmersiveOverlayOpen(false); };
  });
  $effect(() => {
    const tr = playerStore.activeTrack;
    lastLyricIndex = -2;
    updateMediaSessionMetadata(tr);
    fetchMissingLyric(tr);
  });

  function seek(e: MouseEvent) {
    if (!audioEl || !playerStore.duration) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    activeEngine.seekTo(((e.clientX - rect.left) / rect.width) * playerStore.duration);
  }

  function handleSetQueue(tracks: Track[], optionsOrIdx: number | SetQueueOptions = 0, maybePlaylistId?: string | number | null) {
    resetSkipTracker();
    activeEngine.setQueue(tracks, optionsOrIdx, maybePlaylistId);
  }
  function handleTogglePlay() {
    activeEngine.togglePlay();
  }

  setQueue = handleSetQueue;
  togglePlay = handleTogglePlay;

  onMount(() => {
    playerStore.restore();
    if (playerStore.curTime > 0) pendingSeekTime = playerStore.curTime;
    const currentTrack = playerStore.activeTrack;
    if (currentTrack) prepareTrackInUI(currentTrack, audioEl);
    activeEngine.mount();
    bindMediaSessionHandlers();
    // ⚠️ iOS 严禁调用 navigator.audioSession (会导致 Safari 系统级死锁崩溃循环刷新)

    const onBeforeUnload = () => playerStore.save();
    const onFocus = () => activeEngine.handleForegroundFocus();
    const onVisibility = () => activeEngine.handleVisibilityChange();
    const onEngineModeChanged = (e: CustomEvent<{ mode: PlaybackEngineMode }>) => {
      if (e.detail?.mode) switchEngine(e.detail.mode);
    };
    const onPlayFolder = (e: CustomEvent) => {
      const { tracks, name } = e.detail;
      const q = parseFolderTracks(tracks);
      if (!q.length) return showToast(t('folder.noPlayableFiles'), 'warning');
      handleSetQueue(q, 0);
      showToast(t('folder.playingFolderStats', { name, count: q.length }), 'success', 3000);
    };
    const onPlayTracksEvent = (e: CustomEvent) => {
      if (e.detail?.tracks) handleSetQueue(e.detail.tracks, e.detail.optionsOrIdx || 0, e.detail.playlistId);
    };
    const onToggleLyricModal = () => { if (playerStore.activeTrack) showLyric = !showLyric; };
    const onCloseLyricModal = () => { showLyric = false; };
    const onTogglePlayEvent = () => handleTogglePlay();

    const spaceShortcut = createSpacebarShortcutHandler({
      hasActiveTrack: () => Boolean(playerStore.activeTrack),
      hasQueue: () => playerStore.queue.length > 0,
      onTogglePlay: handleTogglePlay,
      onToggleLyric: () => { showLyric = !showLyric; },
      onStartQueueLyric: () => { playerStore.qIndex = 0; showLyric = true; void activeEngine.ensurePlay(true); }
    });

    const listeners: [string, EventListener, EventTarget?][] = [
      ['keydown', spaceShortcut.handler as EventListener],
      ['beforeunload', onBeforeUnload as EventListener],
      ['focus', onFocus as EventListener],
      ['wyy:engine-mode-changed', onEngineModeChanged as EventListener],
      ['svelte:playFolder', onPlayFolder as EventListener],
      ['wyy:play-tracks', onPlayTracksEvent as EventListener],
      ['wyy:sleep-timer-trigger', handleSleepTimerTrigger as EventListener],
      ['wyy:toggle-lyric-modal', onToggleLyricModal as EventListener],
      ['wyy:close-lyric-modal', onCloseLyricModal as EventListener],
      ['wyy:toggle-play', onTogglePlayEvent as EventListener],
      ['visibilitychange', onVisibility as EventListener, document]
    ];
    listeners.forEach(([ev, fn, target]) => (target || window).addEventListener(ev, fn));
    const detachTelemetry = playbackTelemetry.attachAudioElement({
      getAudioEl: () => audioEl,
      getDesired: () => activeEngine.getDesired(),
      isUrlExpired: isTrackUrlExpired
    });

    return () => {
      spaceShortcut.cleanup();
      detachTelemetry();
      activeEngine.destroy();
      listeners.forEach(([ev, fn, target]) => (target || window).removeEventListener(ev, fn));
    };
  });
</script>

<!-- 全局原生 Audio 引擎 (严禁 crossorigin 与 iOS Web Audio 接入，确保外链 CDN 与熄屏直通播放) -->
<audio
  bind:this={audioEl} playsinline preload="auto"
  onplay={() => activeEngine.onAudioPlay()}
  onpause={() => activeEngine.onAudioPause()}
  ontimeupdate={(e) => {
    const a = e.currentTarget as HTMLAudioElement;
    if (a && !isSilentWavUrl(a.src)) {
      noteTrackPlaybackProgress(playerStore.activeTrack, a.currentTime, a.duration, a);
    }
    activeEngine.onAudioTimeUpdate(e);
  }}
  onloadedmetadata={(e) => activeEngine.onAudioLoadedMetadata(e)}
  onseeked={(e) => activeEngine.onAudioSeeked(e)}
  onerror={() => activeEngine.onAudioError()}
  onended={(e) => {
    const a = e.currentTarget as HTMLAudioElement;
    if (a && !isSilentWavUrl(a.src)) resetSkipTracker();
    activeEngine.onAudioEnded(e);
  }}
></audio>

<!-- 🎬 现代专业音频播放控制栏 -->
<PlayerBar
  curTrack={playerStore.activeTrack} queue={playerStore.queue} playing={playerStore.playing} loading={playerStore.loading}
  curTime={playerStore.curTime} duration={playerStore.duration} playMode={playerStore.playMode}
  bind:vol={playerStore.vol} bind:minimized={isPlayerMinimized} onTogglePlay={handleTogglePlay}
  onPrev={handleManualPrev} onNext={handleManualNext}
  onToggleMode={() => activeEngine.onToggleMode()} onSeek={seek} onLyric={() => showLyric = !showLyric}
  onPeq={() => showPeq = !showPeq} onQueue={() => showDrawer = !showDrawer}
  onClearQueue={handleClearQueue}
  {likedSet} onToggleLike={() => onToggleLike(playerStore.activeTrack?.id, playerStore.activeTrack?.name || '', playerStore.activeTrack?.artist, playerStore.activeTrack)}
  {onSong}
/>

<!-- 📜 全局弹出层组件群 (播放列表抽屉 · 黑胶歌词大屏 · PEQ 均衡器) -->
<PlayerOverlays
  bind:showDrawer bind:showLyric bind:showPeq {likedSet} {onToggleLike} {onReveal}
  onPlayIndex={handleManualPlayIndex}
  onClearQueue={handleClearQueue}
  onShuffle={() => activeEngine.onShuffle()}
  onTogglePlay={handleTogglePlay}
  onPrev={handleManualPrev}
  onNext={handleManualNext}
  onToggleMode={() => activeEngine.onToggleMode()}
  onSeek={seek}
  onSeekTime={(time) => activeEngine.seekTo(time)}
/>
