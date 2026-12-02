<script lang="ts">
  import { formatTime } from '../lib/utils';
  import { appAnimationState } from '../lib/appAnimationState.svelte';

  let {
    curTime = 0,
    duration = 0,
    progressRatio = 0,
    onSeek,
    skinId = 'vinyl'
  } = $props<{
    curTime: number;
    duration: number;
    progressRatio: number;
    onSeek: (e: MouseEvent) => void;
    skinId?: string;
  }>();

  let hoverRatio = $state<number | null>(null);
  let hoverTime = $derived(hoverRatio !== null && duration > 0 ? hoverRatio * duration : 0);
  let isHovered = $derived(hoverRatio !== null);

  function handleMouseMove(e: MouseEvent) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (rect.width > 0) {
      hoverRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    }
  }

  function handleMouseLeave() {
    hoverRatio = null;
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="flex items-center gap-2.5 w-full select-none">
  <!-- 当前播放时间 -->
  <span
    class="text-[11px] font-mono tabular-nums min-w-[36px] text-center shrink-0 {skinId === 'winamp' || skinId === 'cassette'
      ? 'text-[#10b981] font-bold drop-shadow-[0_0_6px_rgba(16,185,129,0.6)]'
      : skinId === 'aurora'
        ? 'text-fuchsia-300 font-medium'
        : skinId === 'spring'
          ? 'text-emerald-300 font-medium'
          : skinId === 'sakura'
            ? 'text-pink-300 font-medium drop-shadow-[0_0_6px_rgba(255,64,129,0.5)]'
            : skinId === 'summer'
              ? 'text-sky-300 font-medium drop-shadow-[0_0_6px_rgba(56,189,248,0.5)]'
              : skinId === 'autumn'
                ? 'text-yellow-300 font-medium drop-shadow-[0_0_6px_rgba(250,204,21,0.5)]'
                : skinId === 'winter'
                  ? 'text-white font-medium drop-shadow-[0_0_6px_rgba(255,255,255,0.7)]'
                  : 'text-white/80 font-medium'}"
  >
    {formatTime(curTime)}
  </span>

  <div
    class="group relative flex-1 h-4 flex items-center cursor-pointer"
    onclick={onSeek}
    onmousemove={handleMouseMove}
    onmouseleave={handleMouseLeave}
  >
    <!-- 背景轨 + GPU scaleX 填充轨 (杜绝 250ms timeupdate 触发全宽 width 重排) -->
    <div
      class="relative w-full h-1 group-hover:h-1.5 rounded-full overflow-hidden transition-[height] duration-150 {skinId === 'winamp'
        ? 'bg-[#0b140d] border border-[#1b3d22]'
        : skinId === 'cassette'
          ? 'bg-[#15171c] border border-white/10'
          : skinId === 'spring'
            ? 'bg-emerald-950/60 border border-emerald-500/20'
            : 'bg-black/10 dark:bg-white/15'}"
    >
      <div
        class="w-full h-full origin-left pointer-events-none {appAnimationState.active ? 'transition-transform duration-100 ease-linear' : 'transition-none'} {skinId === 'winamp'
          ? 'bg-gradient-to-r from-emerald-600 to-[#10b981]'
          : skinId === 'aurora'
            ? 'bg-gradient-to-r from-[var(--skin-dominant,#8b5cf6)] to-[var(--skin-accent,#ef4444)]'
            : skinId === 'cassette'
              ? 'bg-gradient-to-r from-amber-700 to-emerald-500'
              : skinId === 'spring'
                ? 'bg-gradient-to-r from-emerald-600 via-emerald-400 to-teal-400'
                : skinId === 'sakura'
                  ? 'bg-gradient-to-r from-pink-500 via-rose-400 to-pink-300'
                  : skinId === 'summer'
                    ? 'bg-gradient-to-r from-sky-600 via-sky-400 to-cyan-300'
                    : skinId === 'autumn'
                      ? 'bg-gradient-to-r from-amber-600 via-yellow-500 to-yellow-300'
                      : skinId === 'winter'
                        ? 'bg-gradient-to-r from-slate-400 via-slate-100 to-white'
                        : 'bg-gradient-to-r from-red-500 to-amber-500'}"
        style="transform: scaleX({Math.min(1, Math.max(0, progressRatio))});"
      ></div>
    </div>

    <!-- 拖拽/悬浮滑块手柄（平时不可见时不再随 250ms 进度更新 left，节省布局重算） -->
    {#if isHovered || skinId === 'winamp'}
      <div
        class="absolute w-2.5 h-2.5 -ml-1 rounded-full shadow-md scale-90 group-hover:scale-125 transition-opacity duration-150 pointer-events-none {skinId === 'winamp'
          ? 'rounded-xs w-2 h-3.5 -ml-1 bg-neutral-300 border border-neutral-700 opacity-90'
          : 'bg-white opacity-100'}"
        style="left: {progressRatio * 100}%;"
      ></div>
    {/if}

    <!-- 🖱️ PC 端 Hover 时间预览气泡 -->
    {#if hoverRatio !== null && duration > 0}
      <div
        class="absolute -top-7 -translate-x-1/2 px-1.5 py-0.5 rounded-md bg-[rgba(15,23,42,0.95)] text-white text-[10px] font-mono shadow-xl border border-white/15 pointer-events-none transition-opacity duration-150 select-none"
        style="left: {hoverRatio * 100}%;"
      >
        {formatTime(hoverTime)}
      </div>
    {/if}
  </div>

  <!-- 总时长 -->
  <span
    class="text-[11px] font-mono tabular-nums min-w-[36px] text-center shrink-0 {skinId === 'winamp' || skinId === 'cassette'
      ? 'text-[#10b981]/70 font-bold'
      : skinId === 'aurora'
        ? 'text-fuchsia-300/70 font-medium'
        : skinId === 'spring'
          ? 'text-emerald-300/70 font-medium'
          : skinId === 'sakura'
            ? 'text-pink-300/70 font-medium'
            : skinId === 'summer'
              ? 'text-sky-300/70 font-medium'
              : skinId === 'autumn'
                ? 'text-yellow-300/70 font-medium'
                : skinId === 'winter'
                  ? 'text-white/80 font-medium'
                  : 'text-white/50 font-medium'}"
  >
    {formatTime(duration)}
  </span>
</div>
