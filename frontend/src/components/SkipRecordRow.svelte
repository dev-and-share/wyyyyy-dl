<script lang="ts">
  import { Archive, CheckSquare, Heart, Play, Square, Trash2 } from '@lucide/svelte';
  import { isNeteaseSkipItem, type SkipRecordItem } from '../lib/player/skipRecords.svelte';
  import { DEFAULT_VINYL_COVER, formatCoverUrl } from '../lib/utils';
  import { t } from '../lib/i18n';

  let {
    item,
    liked = false,
    checked = false,
    isCurrent = false,
    onToggleSelect,
    onToggleLike,
    onPlay,
    onArchive,
    onDelete
  } = $props<{
    item: SkipRecordItem;
    liked?: boolean;
    checked?: boolean;
    isCurrent?: boolean;
    onToggleSelect: () => void;
    onToggleLike: () => void;
    onPlay: () => void;
    onArchive: () => void;
    onDelete: () => void;
  }>();

  function formatSec(sec: number | undefined): string {
    if (!sec || !Number.isFinite(sec) || sec <= 0) return '0:00';
    const total = Math.floor(sec);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  function formatRelativeTime(ts: number | undefined): string {
    if (!ts) return '';
    const diff = Date.now() - ts;
    if (diff < 60_000) return t('skip.time.justNow');
    if (diff < 3_600_000) return t('skip.time.minsAgo', { count: Math.floor(diff / 60_000) });
    if (diff < 86_400_000) return t('skip.time.hoursAgo', { count: Math.floor(diff / 3_600_000) });
    return t('skip.time.daysAgo', { count: Math.floor(diff / 86_400_000) });
  }

  function badgeColorClass(count: number): string {
    if (count >= 5) return 'bg-red-500/15 text-red-500 border-red-500/30';
    if (count >= 3) return 'bg-orange-500/15 text-orange-500 border-orange-500/30';
    return 'bg-amber-500/15 text-amber-500 border-amber-500/30';
  }
</script>

<li
  data-testid="skip-row-{item.trackKey}"
  class="flex items-center gap-2.5 px-3 py-2.5 transition-colors {checked ? 'bg-orange-500/10' : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.03]'}"
>
  <button
    type="button"
    class="bg-transparent border-none p-0 cursor-pointer shrink-0 flex items-center"
    onclick={onToggleSelect}
    aria-label={item.songName}
  >
    {#if checked}
      <CheckSquare size={16} class="text-orange-500" />
    {:else}
      <Square size={16} class="text-[var(--text-muted)]" />
    {/if}
  </button>

  <img
    src={formatCoverUrl(item.coverUrl, 120) || DEFAULT_VINYL_COVER}
    alt={item.songName}
    class="w-9 h-9 rounded-lg object-cover shrink-0 bg-black/10"
    loading="lazy"
  />

  <div class="flex-1 min-w-0">
    <div class="flex items-center gap-1.5 min-w-0">
      <span class="text-xs font-bold text-[var(--text-main)] truncate {isCurrent ? 'text-red-500' : ''}">
        {item.songName}
      </span>
      <span class="text-[10px] font-bold px-1.5 py-0.2 rounded-full border shrink-0 {badgeColorClass(item.skipCount)}">
        {t('skip.countBadge', { count: item.skipCount })}
      </span>
      {#if !isNeteaseSkipItem(item)}
        <span class="text-[10px] px-1 py-0.2 rounded bg-emerald-500/15 text-emerald-500 shrink-0">
          {item.isLocal ? t('common.local') : 'MF'}
        </span>
      {/if}
    </div>
    <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5 flex items-center gap-1.5">
      <span class="truncate">{item.artist || t('common.unknownArtist')}</span>
      <span class="opacity-40">·</span>
      <span class="shrink-0">{t('skip.avgPos', { time: formatSec(item.avgSkipAtSec) })}</span>
      {#if item.lastSkippedAt}
        <span class="opacity-40 hidden sm:inline">·</span>
        <span class="shrink-0 hidden sm:inline text-[var(--text-muted)]">{formatRelativeTime(item.lastSkippedAt)}</span>
      {/if}
    </div>
  </div>

  <div class="flex items-center gap-1 shrink-0">
    <button
      type="button"
      class="w-7 h-7 rounded-lg flex items-center justify-center bg-transparent hover:bg-black/5 dark:hover:bg-white/10 border-none cursor-pointer {liked ? 'text-red-500' : 'text-[var(--text-muted)]'}"
      onclick={onToggleLike}
      title={liked ? t('skip.action.unlike') : t('skip.action.like')}
    >
      <Heart size={14} fill={liked ? 'currentColor' : 'none'} />
    </button>
    <button
      type="button"
      class="w-7 h-7 rounded-lg flex items-center justify-center bg-transparent hover:bg-black/5 dark:hover:bg-white/10 border-none cursor-pointer text-[var(--text-secondary)] hover:text-[var(--text-main)]"
      onclick={onPlay}
      title={t('player.play')}
    >
      <Play size={14} />
    </button>
    <button
      type="button"
      class="w-7 h-7 rounded-lg flex items-center justify-center bg-transparent hover:bg-emerald-500/15 border-none cursor-pointer text-emerald-500"
      onclick={onArchive}
      title={t('skip.batch.moveToArchive')}
    >
      <Archive size={14} />
    </button>
    <button
      type="button"
      class="w-7 h-7 rounded-lg flex items-center justify-center bg-transparent hover:bg-red-500/15 border-none cursor-pointer text-[var(--text-muted)] hover:text-red-500"
      onclick={onDelete}
      title={t('common.delete')}
    >
      <Trash2 size={13} />
    </button>
  </div>
</li>
