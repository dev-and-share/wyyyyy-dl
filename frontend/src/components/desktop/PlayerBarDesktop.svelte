<script lang="ts">
  import { formatArtist, DEFAULT_VINYL_COVER, platform, formatCoverUrl } from '../../lib/utils';
  import type { Track } from '../../lib/types';
  import PlayerCoverRing from '../PlayerCoverRing.svelte';
  import PlayerProgressBar from '../PlayerProgressBar.svelte';
  import PlayerControls from '../PlayerControls.svelte';
  import PlayerIcon from '../PlayerIcon.svelte';
  import TrackSourceBadge from '../TrackSourceBadge.svelte';
  import TrackLikeBtn from '../TrackLikeBtn.svelte';
  import { isTrackLiked } from '../../lib/likeStore.svelte';
  import { skin } from '../../lib/skinStore.svelte';
  import WinampMiniVisualizer from '../skins/WinampMiniVisualizer.svelte';
  import CassetteMiniSpools from '../skins/CassetteMiniSpools.svelte';
  import { customBgStore } from '../../lib/customBgStore.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { X } from '@lucide/svelte';
  import { aiStudioStore } from '../../lib/aiStudio/aiStudioStore.svelte';
  import { appAnimationState } from '../../lib/appAnimationState.svelte';

  let {
    curTrack,
    queue = [],
    playing = false,
    loading = false,
    curTime = 0,
    duration = 0,
    playMode = 'list',
    vol = $bindable(0.8),
    progressRatio = 0,
    ringDashOffset = 0,
    likedSet = new Set<number>(),
    onTogglePlay,
    onPrev,
    onNext,
    onToggleMode,
    onSeek,
    onLyric,
    onPeq,
    onQueue,
    onToggleLike = () => {},
    onMinimize,
    onSong
  } = $props<{
    curTrack: Track | null;
    queue: Track[];
    playing: boolean;
    loading?: boolean;
    curTime: number;
    duration: number;
    playMode: 'list' | 'single' | 'shuffle';
    vol: number;
    progressRatio: number;
    ringDashOffset: number;
    likedSet?: Set<number>;
    onTogglePlay: () => void;
    onPrev: () => void;
    onNext: () => void;
    onToggleMode: () => void;
    onSeek: (e: MouseEvent) => void;
    onLyric: () => void;
    onPeq: () => void;
    onQueue: () => void;
    onToggleLike?: () => void;
    onMinimize: () => void;
    onSong?: (id: string) => void;
  }>();

  let isLiked = $derived(curTrack ? isTrackLiked(curTrack.id, curTrack.name, curTrack.artist) : false);
</script>

<div
  data-testid="player-bar-desktop"
  class="fixed bottom-0 left-0 right-0 h-[76px] z-[9998] px-6 flex items-center transition-all duration-300 select-none overflow-hidden {skin.current === 'winamp'
    ? 'border-t-2 border-l-2 border-white/20 border-b-2 border-r-2 border-black/90 shadow-2xl'
    : skin.current === 'cassette'
      ? 'border-t-2 border-[#2c3038] shadow-2xl'
      : skin.current === 'aurora'
        ? 'border-t border-white/20 shadow-[0_-8px_32px_var(--skin-glow,rgba(239,68,68,0.25))]'
        : skin.current === 'spring'
          ? 'border-t border-emerald-500/25 shadow-[0_-8px_32px_rgba(16,185,129,0.25)]'
          : 'border-t border-[var(--border-color,rgba(255,255,255,0.12))] shadow-[-12px_48px_rgba(0,0,0,0.45)]'}"
  style="{skin.cssVars}"
>
  <!-- 🎨 独立背景毛玻璃兄弟层：避免内部旋转/进度动画子层触发整条底栏 40px backdrop-blur 每帧重算 -->
  <div
    class="absolute inset-0 pointer-events-none z-0 {skin.current === 'winamp'
      ? 'bg-gradient-to-b from-[#303642] via-[#21252d] to-[#171920]'
      : skin.current === 'cassette'
        ? 'bg-[#181a1f]'
        : skin.current === 'aurora'
          ? 'bg-slate-950/70 backdrop-blur-2xl'
          : skin.current === 'spring'
            ? 'bg-[#071711]/95 backdrop-blur-2xl'
            : 'bg-[var(--card-bg-solid,#0f172a)]/95 backdrop-blur-2xl'}"
    aria-hidden="true"
  ></div>
  {#if customBgStore.enabled && customBgStore.url}
    <!-- 🌄 自定义背景半透明毛玻璃层 -->
    <div class="absolute inset-0 pointer-events-none overflow-hidden z-0 select-none" aria-hidden="true">
      {#if customBgStore.type === 'image'}
        <img
          src={customBgStore.url}
          alt=""
          class="w-full h-full transition-[filter,transform,object-position] duration-300"
          style="
            filter: blur({Math.max(customBgStore.blur, 10)}px);
            object-fit: {customBgStore.fit};
            object-position: {customBgStore.positionX}% {customBgStore.positionY}%;
            transform: scale({customBgStore.scale * 1.1});
            transform-origin: {customBgStore.positionX}% {customBgStore.positionY}%;
          "
        />
      {:else if customBgStore.type === 'video'}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video
          src={customBgStore.url}
          autoplay
          loop
          muted
          playsinline
          class="w-full h-full transition-[filter,transform,object-position] duration-300"
          style="
            filter: blur({Math.max(customBgStore.blur, 10)}px);
            object-fit: {customBgStore.fit};
            object-position: {customBgStore.positionX}% {customBgStore.positionY}%;
            transform: scale({customBgStore.scale * 1.1});
            transform-origin: {customBgStore.positionX}% {customBgStore.positionY}%;
          "
        ></video>
      {/if}
      <div
        class="absolute inset-0 pointer-events-none transition-colors duration-200"
        style="background: rgba(10, 14, 26, {Math.max(customBgStore.dimOpacity, 0.45)});"
      ></div>
    </div>
  {/if}

  <div class="relative z-10 w-full max-w-[1280px] mx-auto flex justify-between items-center gap-5">
    <!-- 1. 左侧：根据皮肤渲染专属封面/状态槽 -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="flex items-center gap-3 flex-1 min-w-[200px] max-w-[360px]">
      <div class="cursor-pointer select-none flex items-center gap-3 flex-1 min-w-0" onclick={onLyric} title={t('player.expandLyric')}>
        {#if skin.current === 'winamp'}
          <!-- Winamp 风格封面 + 经典示波频谱 -->
          <div class="flex items-center gap-2 shrink-0">
            <div class="w-11 h-11 rounded-xs overflow-hidden border border-white/30 shadow-sm shrink-0">
              <img
                src={formatCoverUrl(curTrack?.cover, 100)}
                alt={t('player.cover')}
                class="w-full h-full object-cover"
                referrerpolicy="no-referrer"
                onerror={(e) => { const img = e.currentTarget as HTMLImageElement; if (img.src !== DEFAULT_VINYL_COVER) img.src = DEFAULT_VINYL_COVER; }}
              />
            </div>
            <WinampMiniVisualizer {playing} barCount={8} />
          </div>
        {:else if skin.current === 'cassette'}
          <!-- 磁带风格微型双轴旋转窗 -->
          <CassetteMiniSpools
            cover={curTrack?.cover || DEFAULT_VINYL_COVER}
            {playing}
            {progressRatio}
            size="md"
          />
        {:else if skin.current === 'aurora'}
          <!-- 极光风格圆角方形悬浮发光封面 -->
          <div
            class="relative w-11 h-11 rounded-xl overflow-hidden shrink-0 shadow-lg border border-white/30 transition-transform hover:scale-105"
            style="box-shadow: 0 0 16px var(--skin-glow, rgba(239, 68, 68, 0.45));"
          >
            <img
              src={formatCoverUrl(curTrack?.cover, 100)}
              alt={t('player.cover')}
              class="w-full h-full object-cover {playing ? 'scale-105' : 'scale-100'} transition-transform duration-500"
              referrerpolicy="no-referrer"
              onerror={(e) => { const img = e.currentTarget as HTMLImageElement; if (img.src !== DEFAULT_VINYL_COVER) img.src = DEFAULT_VINYL_COVER; }}
            />
          </div>
        {:else if skin.current === 'spring'}
          <!-- 春日青绿翡翠唱片 -->
          <div class="relative w-11 h-11 rounded-full p-0.5 bg-gradient-to-tr from-emerald-600 to-teal-400 shrink-0 shadow-md shadow-emerald-500/20">
            <img
              src={formatCoverUrl(curTrack?.cover, 100)}
              alt={t('player.cover')}
              class="w-full h-full rounded-full object-cover transform-gpu {playing && appAnimationState.shellActive ? 'animate-[spin_20s_linear_infinite]' : ''}"
              referrerpolicy="no-referrer"
              onerror={(e) => { const img = e.currentTarget as HTMLImageElement; if (img.src !== DEFAULT_VINYL_COVER) img.src = DEFAULT_VINYL_COVER; }}
            />
          </div>
        {:else}
          <!-- 经典黑胶唱片环 -->
          <PlayerCoverRing
            cover={curTrack?.cover || DEFAULT_VINYL_COVER}
            {playing}
            {ringDashOffset}
            size="md"
          />
        {/if}

        <div class="flex flex-col overflow-hidden min-w-0 flex-1">
          <div class="flex items-center gap-1.5 overflow-hidden">
            {#if skin.current === 'winamp'}
              <span class="text-xs text-amber-400 font-mono">⚡</span>
            {:else if skin.current === 'spring'}
              <span class="text-xs text-emerald-400">🌱</span>
            {/if}
            <button
              type="button"
              class="text-sm font-semibold truncate leading-tight bg-transparent border-none p-0 text-left cursor-pointer hover:underline hover:text-red-400 transition-colors {skin.current === 'winamp'
                ? 'font-mono text-[#10b981] drop-shadow-[0_0_4px_rgba(16,185,129,0.5)]'
                : skin.current === 'cassette'
                  ? 'font-mono text-neutral-200'
                  : skin.current === 'spring'
                    ? 'text-emerald-400 font-semibold'
                    : 'text-[var(--text-main,#0f172a)]'}"
              onclick={() => {
                if (curTrack?.id && onSong) onSong(String(curTrack.id));
                else if (onLyric) onLyric();
              }}
              title={curTrack?.id && onSong ? t('playlist.viewSongDetails') : (curTrack?.name || t('player.noTrackPlaying'))}
            >
              {curTrack?.name || t('player.noTrackPlaying')}
            </button>
            {#if loading}
              <!-- svelte-ignore a11y_click_events_have_key_events -->
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <span
                class="text-[10px] px-1.5 py-0.5 rounded-full bg-purple-500/15 text-purple-400 border border-purple-500/30 flex items-center gap-1 shrink-0 animate-pulse font-normal cursor-pointer hover:bg-purple-500/25 active:scale-95 transition-all"
                onclick={(e) => { e.stopPropagation(); onTogglePlay(); }}
                title={t('player.cancelLoading')}
              >
                <span class="w-1.5 h-1.5 rounded-full bg-purple-400 animate-ping"></span>
                <span>{t('player.loadingTrack')}</span>
                <X size={10} strokeWidth={2.5} class="opacity-70 hover:opacity-100 ml-0.5" />
              </span>
            {/if}
            {#if curTrack}
              <TrackSourceBadge
                id={curTrack.id}
                name={curTrack.name}
                artist={curTrack.artist}
                path={curTrack.filePath}
                item={curTrack}
                isLocal={curTrack.isLocal}
                {curTrack}
                class="ml-1 shrink-0"
              />
              <!-- svelte-ignore a11y_click_events_have_key_events -->
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <span class="inline-flex items-center shrink-0 ml-0.5" onclick={(e) => e.stopPropagation()}>
                <TrackLikeBtn liked={isLiked} onclick={onToggleLike} />
              </span>
              <button
                type="button"
                data-testid="btn-ai-studio"
                class="w-6 h-6 rounded-md flex items-center justify-center text-purple-400 hover:text-purple-300 hover:bg-purple-500/15 active:scale-95 transition-all cursor-pointer shrink-0 ml-0.5 group"
                onclick={(e) => {
                  e.stopPropagation();
                  if (curTrack) aiStudioStore.open({ id: curTrack.id, name: curTrack.name, artist: formatArtist(curTrack.artist) });
                }}
                title="AI 创作类似歌曲 (YuE2 / MiniMax / ACE-Step)"
              >
                <PlayerIcon name="sparkles" size={14} class="group-hover:rotate-12 group-hover:scale-110 transition-transform" />
              </button>
            {/if}
          </div>
          <div
            class="text-xs truncate mt-0.5 {skin.current === 'winamp'
              ? 'font-mono text-emerald-400/70'
              : skin.current === 'cassette'
                ? 'font-mono text-neutral-400'
                : skin.current === 'spring'
                  ? 'text-emerald-300/70'
                  : 'text-[var(--text-secondary,#64748b)]'}"
          >
            {formatArtist(curTrack?.artist) || t('player.unknownArtist')}
          </div>
        </div>
      </div>
    </div>

    <!-- 2. 中间：按皮肤定制的核心控制按键 + 全宽进度条 -->
    <div class="flex flex-col items-center justify-center flex-2 max-w-[580px] gap-1.5 w-full">
      <PlayerControls
        {playing}
        {loading}
        {playMode}
        {onTogglePlay}
        {onPrev}
        {onNext}
        {onToggleMode}
        size="md"
        skinId={skin.current}
      />
      <PlayerProgressBar
        {curTime}
        {duration}
        {progressRatio}
        {onSeek}
        skinId={skin.current}
      />
    </div>

    <!-- 3. 右侧：功能控制与平滑音量条 -->
    <div class="flex items-center justify-end gap-3 flex-1 min-w-[220px] max-w-[320px]">
      <button
        type="button"
        class="w-8.5 h-8.5 rounded-lg flex items-center justify-center text-[var(--text-main)] hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition-all cursor-pointer"
        onclick={onLyric}
        title={t('player.lyricsStage')}
      >
        <PlayerIcon name="mic" size={17} />
      </button>
      {#if platform.canUseAudioProcessing}
        <button
          type="button"
          class="w-8.5 h-8.5 rounded-lg flex items-center justify-center text-[var(--text-main)] hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition-all cursor-pointer"
          onclick={onPeq}
          title={t('peq.title')}
        >
          <PlayerIcon name="equalizer" size={17} />
        </button>
      {/if}
      <button
        data-testid="btn-toggle-drawer"
        type="button"
        class="relative w-8.5 h-8.5 rounded-lg flex items-center justify-center text-[var(--text-main)] hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition-all cursor-pointer"
        onclick={onQueue}
        title={t('player.playlist')}
      >
        <PlayerIcon name="list" size={17} />
        <span class="absolute -top-0.5 -right-0.5 bg-red-500 text-white text-[9px] font-bold px-1 py-px rounded-full border border-white/60 leading-none">
          {queue.length}
        </span>
      </button>

      {#if platform.canAdjustVolume}
        <div class="flex items-center gap-1.5">
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <span
            class="cursor-pointer select-none text-[var(--text-main)] flex items-center"
            onclick={() => { vol = vol > 0 ? 0 : 0.8; }}
            title={t('player.muteToggle')}
          >
            <PlayerIcon name={vol === 0 ? 'volume-mute' : vol < 0.4 ? 'volume-low' : 'volume'} size={18} />
          </span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.02"
            bind:value={vol}
            class="w-20 h-1 cursor-pointer bg-black/10 dark:bg-white/15 rounded-lg {skin.current === 'winamp' || skin.current === 'spring'
              ? 'accent-emerald-500'
              : skin.current === 'aurora'
                ? 'accent-[var(--skin-accent,#ef4444)]'
                : 'accent-red-500'}"
          />
        </div>
      {/if}

      <button
        type="button"
        class="w-7 h-7 rounded-full flex items-center justify-center text-xs text-[var(--text-muted)] hover:text-red-400 hover:bg-red-500/15 active:scale-95 transition-all cursor-pointer"
        onclick={onMinimize}
        title={t('player.minimize')}
      >
        <PlayerIcon name="close" size={13} />
      </button>
    </div>
  </div>
</div>
