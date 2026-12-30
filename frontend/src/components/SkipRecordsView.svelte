<script lang="ts">
  import { onMount } from 'svelte';
  import {
    Archive, ArrowLeft, CheckSquare, HeartOff,
    RefreshCw, Search, SkipForward, Square, Trash2, X
  } from '@lucide/svelte';
  import DesktopViewHeader from './desktop/DesktopViewHeader.svelte';
  import SkipArchiveModal from './SkipArchiveModal.svelte';
  import SkipRecordRow from './SkipRecordRow.svelte';
  import Modal from './Modal.svelte';
  import {
    skipRecordsState,
    loadSkipRecords,
    deleteSkipRecords,
    clearSkipRecords,
    setSkipRecordEnabled,
    setSkipMinSeconds,
    isNeteaseSkipItem,
    skipItemToTrack,
    type SkipRecordItem
  } from '../lib/player/skipRecords.svelte';
  import { batchUnlikeSkipItems } from '../lib/player/skipBatchActions';
  import { isTrackLiked, toggleLike } from '../lib/likeStore.svelte';
  import { matchesKeyword } from '../lib/utils';
  import { layoutState } from '../lib/layout.svelte';
  import { switchTab, AppRoute } from '../lib/router.svelte';
  import { t } from '../lib/i18n';

  let {
    curTrack = null,
    playing = false,
    onPlayQueue,
    showToast
  } = $props<{
    curTrack?: any;
    playing?: boolean;
    onPlayQueue: (tracks: any[], optionsOrIdx?: any) => void;
    showToast: (m: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  }>();

  let keyword = $state('');
  let filterMode = $state<'all' | 'liked' | 'frequent' | 'netease' | 'local'>('all');
  let sortMode = $state<'count' | 'recent' | 'avg_time'>('count');
  let selectedKeys = $state<Set<string>>(new Set());
  let archiveTargets = $state<SkipRecordItem[] | null>(null);
  let showClearConfirm = $state(false);
  let batchBusy = $state(false);

  onMount(() => {
    void loadSkipRecords({ sort: sortMode });
  });

  const likedTotal = $derived(
    skipRecordsState.items.filter((i) => isTrackLiked(i.songId, i.songName, i.artist)).length
  );

  const filteredItems = $derived.by(() => {
    const kw = keyword.trim();
    const list = skipRecordsState.items.filter((item) => {
      if (filterMode === 'liked' && !isTrackLiked(item.songId, item.songName, item.artist)) return false;
      if (filterMode === 'frequent' && (item.skipCount || 0) < 3) return false;
      if (filterMode === 'netease' && !isNeteaseSkipItem(item)) return false;
      if (filterMode === 'local' && isNeteaseSkipItem(item)) return false;
      if (kw) {
        return matchesKeyword(item.songName, kw) ||
          matchesKeyword(item.artist, kw) ||
          matchesKeyword(item.album, kw);
      }
      return true;
    });
    const sorted = [...list];
    if (sortMode === 'recent') {
      sorted.sort((a, b) => (b.lastSkippedAt || 0) - (a.lastSkippedAt || 0) || (b.skipCount || 0) - (a.skipCount || 0));
    } else if (sortMode === 'avg_time') {
      sorted.sort((a, b) => (a.avgSkipAtSec || 0) - (b.avgSkipAtSec || 0) || (b.skipCount || 0) - (a.skipCount || 0));
    } else {
      sorted.sort((a, b) => (b.skipCount || 0) - (a.skipCount || 0) || (b.lastSkippedAt || 0) - (a.lastSkippedAt || 0));
    }
    return sorted;
  });

  const selectedItems = $derived(
    filteredItems.filter((i) => selectedKeys.has(i.trackKey))
  );
  const allFilteredSelected = $derived(
    filteredItems.length > 0 && selectedItems.length === filteredItems.length
  );

  function toggleSelect(key: string) {
    const next = new Set(selectedKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    selectedKeys = next;
  }

  function toggleSelectAll() {
    if (allFilteredSelected) {
      selectedKeys = new Set();
    } else {
      selectedKeys = new Set(filteredItems.map((i) => i.trackKey));
    }
  }

  function handlePlay(item: SkipRecordItem) {
    onPlayQueue([skipItemToTrack(item)], { startIndex: 0, isExplicitTrack: true });
  }

  async function handleBatchUnlike() {
    if (!selectedItems.length || batchBusy) return;
    batchBusy = true;
    try {
      const res = await batchUnlikeSkipItems(selectedItems);
      if (res.removed > 0) {
        showToast(t('skip.batch.unlikeSuccess', { count: res.removed }), 'success');
      } else if (res.skipped === selectedItems.length) {
        showToast(t('skip.batch.noneLiked'), 'info');
      } else {
        showToast(t('skip.batch.unlikeFailed'), 'warning');
      }
    } finally {
      batchBusy = false;
    }
  }

  async function handleDeleteKeys(keys: string[]) {
    if (!keys.length) return;
    const ok = await deleteSkipRecords(keys);
    if (ok) {
      const next = new Set(selectedKeys);
      keys.forEach((k) => next.delete(k));
      selectedKeys = next;
      showToast(t('skip.batch.deletedCount', { count: keys.length }), 'success');
    } else {
      showToast(t('skip.batch.deleteFailed'), 'error');
    }
  }

  async function handleConfirmClearAll() {
    showClearConfirm = false;
    const ok = await clearSkipRecords();
    if (ok) {
      selectedKeys = new Set();
      showToast(t('skip.batch.clearedAll'), 'success');
    } else {
      showToast(t('skip.batch.deleteFailed'), 'error');
    }
  }
</script>

<div class="flex flex-col gap-3.5 w-full animate-fade-in" data-testid="skip-records-view">
  {#if layoutState.isDesktop}
    <DesktopViewHeader
      icon="⏭️"
      title={t('skip.title')}
      badge={t('skip.summaryBadge', { tracks: skipRecordsState.total, skips: skipRecordsState.totalSkips })}
      badgeType="default"
      subtitle={t('skip.subtitle')}
    >
      {#snippet actions()}
        <div class="flex items-center gap-2 shrink-0">
          <button
            type="button"
            class="btn-secondary px-2.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            onclick={() => loadSkipRecords({ sort: sortMode })}
          >
            <RefreshCw size={13} class={skipRecordsState.loading ? 'animate-spin' : ''} />
            <span>{t('common.refresh')}</span>
          </button>
          {#if skipRecordsState.items.length > 0}
            <button
              type="button"
              class="btn-secondary px-2.5 py-1.5 rounded-xl text-xs font-semibold text-red-500 hover:bg-red-500/10 inline-flex items-center gap-1.5 cursor-pointer"
              onclick={() => (showClearConfirm = true)}
            >
              <Trash2 size={13} />
              <span>{t('common.clear')}</span>
            </button>
          {/if}
        </div>
      {/snippet}
    </DesktopViewHeader>
  {:else}
    <!-- Mobile compact header -->
    <div class="flex items-center justify-between gap-2 pt-1">
      <div class="flex items-center gap-2 min-w-0">
        <button
          type="button"
          class="w-8 h-8 rounded-xl bg-black/5 dark:bg-white/5 border border-[var(--border-subtle)] flex items-center justify-center text-[var(--text-main)] cursor-pointer shrink-0"
          onclick={() => switchTab(AppRoute.PLAYLIST)}
          aria-label={t('common.back')}
        >
          <ArrowLeft size={16} />
        </button>
        <div class="min-w-0">
          <h1 class="text-sm font-bold text-[var(--text-main)] truncate flex items-center gap-1.5">
            <SkipForward size={15} class="text-orange-500 shrink-0" />
            <span>{t('skip.title')}</span>
          </h1>
          <div class="text-[11px] text-[var(--text-muted)] truncate">
            {t('skip.summaryBadge', { tracks: skipRecordsState.total, skips: skipRecordsState.totalSkips })}
          </div>
        </div>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          class="btn-secondary w-8 h-8 rounded-xl flex items-center justify-center cursor-pointer"
          onclick={() => loadSkipRecords({ sort: sortMode })}
          aria-label={t('common.refresh')}
        >
          <RefreshCw size={13} class={skipRecordsState.loading ? 'animate-spin' : ''} />
        </button>
        {#if skipRecordsState.items.length > 0}
          <button
            type="button"
            class="btn-secondary w-8 h-8 rounded-xl flex items-center justify-center text-red-500 cursor-pointer"
            onclick={() => (showClearConfirm = true)}
            aria-label={t('common.clear')}
          >
            <Trash2 size={13} />
          </button>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Tracking controls + summary strip -->
  <div class="flex flex-wrap items-center justify-between gap-2.5 p-3 rounded-2xl bg-[var(--card-bg)] border border-[var(--border-subtle)] text-xs">
    <div class="flex items-center gap-3 flex-wrap">
      <label class="inline-flex items-center gap-2 cursor-pointer select-none font-semibold text-[var(--text-main)]">
        <input
          type="checkbox"
          data-testid="toggle-skip-enabled"
          checked={skipRecordsState.enabled}
          onchange={(e) => setSkipRecordEnabled((e.currentTarget as HTMLInputElement).checked)}
          class="w-4 h-4 accent-orange-500 cursor-pointer"
        />
        <span>{t('skip.enableToggle')}</span>
      </label>
      <label class="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
        <span>{t('skip.minSecLabel')}</span>
        <select
          data-testid="select-skip-min-sec"
          value={skipRecordsState.minSkipSeconds}
          onchange={(e) => setSkipMinSeconds(Number((e.currentTarget as HTMLSelectElement).value))}
          class="px-2 py-0.5 rounded-lg bg-[var(--input-bg)] border border-[var(--input-border)] text-[var(--text-main)] text-xs cursor-pointer"
        >
          <option value={2}>2s</option>
          <option value={3}>3s</option>
          <option value={5}>5s</option>
          <option value={8}>8s</option>
        </select>
      </label>
    </div>
    <span class="text-[11px] text-[var(--text-muted)]">{t('skip.ignoreHint')}</span>
  </div>

  <!-- Search + Filter chips + Sort -->
  <div class="flex flex-col gap-2">
    <div class="flex items-center gap-2">
      <div class="relative flex-1 min-w-0">
        <Search size={13} class="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none" />
        <input
          type="text"
          bind:value={keyword}
          placeholder={t('skip.searchPlaceholder')}
          class="w-full pl-8 pr-7 py-1.5 rounded-xl text-xs bg-[var(--input-bg)] border border-[var(--input-border)] text-[var(--text-main)] focus:outline-none focus:border-orange-500/60"
        />
        {#if keyword}
          <button
            type="button"
            class="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-main)] bg-transparent border-none cursor-pointer"
            onclick={() => (keyword = '')}
          >
            <X size={13} />
          </button>
        {/if}
      </div>
      <select
        bind:value={sortMode}
        class="px-2.5 py-1.5 rounded-xl text-xs bg-[var(--input-bg)] border border-[var(--input-border)] text-[var(--text-main)] cursor-pointer shrink-0"
      >
        <option value="count">{t('skip.sort.count')}</option>
        <option value="recent">{t('skip.sort.recent')}</option>
        <option value="avg_time">{t('skip.sort.avgTime')}</option>
      </select>
    </div>

    <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
      {#each [
        { id: 'all', label: t('skip.filter.all', { count: skipRecordsState.items.length }) },
        { id: 'liked', label: t('skip.filter.liked', { count: likedTotal }) },
        { id: 'frequent', label: t('skip.filter.frequent') },
        { id: 'netease', label: t('skip.filter.netease') },
        { id: 'local', label: t('skip.filter.local') }
      ] as chip}
        <button
          type="button"
          data-testid="skip-filter-{chip.id}"
          class="px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer border transition-all {filterMode === chip.id ? 'bg-orange-500 text-white border-orange-500 shadow-sm' : 'bg-[var(--card-bg)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:text-[var(--text-main)]'}"
          onclick={() => (filterMode = chip.id as any)}
        >
          {chip.label}
        </button>
      {/each}
    </div>
  </div>

  <!-- Select-all + Batch action bar -->
  {#if filteredItems.length > 0}
    <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--card-bg)] border border-[var(--border-subtle)] text-xs">
      <button
        type="button"
        data-testid="btn-skip-select-all"
        class="inline-flex items-center gap-1.5 text-[var(--text-main)] font-semibold bg-transparent border-none cursor-pointer"
        onclick={toggleSelectAll}
      >
        {#if allFilteredSelected}
          <CheckSquare size={15} class="text-orange-500" />
        {:else}
          <Square size={15} class="text-[var(--text-muted)]" />
        {/if}
        <span>
          {selectedItems.length > 0
            ? t('skip.batch.selected', { count: selectedItems.length })
            : t('skip.batch.selectAll')}
        </span>
      </button>

      {#if selectedItems.length > 0}
        <div class="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            data-testid="btn-batch-unlike"
            disabled={batchBusy}
            class="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-red-500/15 text-red-500 border border-red-500/30 hover:bg-red-500/25 cursor-pointer inline-flex items-center gap-1 disabled:opacity-50"
            onclick={handleBatchUnlike}
          >
            <HeartOff size={12} />
            <span>{t('skip.batch.unlike')}</span>
          </button>
          <button
            type="button"
            data-testid="btn-batch-archive"
            disabled={batchBusy}
            class="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-emerald-500/15 text-emerald-500 border border-emerald-500/30 hover:bg-emerald-500/25 cursor-pointer inline-flex items-center gap-1 disabled:opacity-50"
            onclick={() => (archiveTargets = [...selectedItems])}
          >
            <Archive size={12} />
            <span>{t('skip.batch.moveToArchive')}</span>
          </button>
          <button
            type="button"
            data-testid="btn-batch-delete"
            disabled={batchBusy}
            class="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-black/5 dark:bg-white/5 text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-red-500 cursor-pointer inline-flex items-center gap-1 disabled:opacity-50"
            onclick={() => handleDeleteKeys(selectedItems.map((i) => i.trackKey))}
          >
            <Trash2 size={12} />
            <span>{t('skip.batch.clearSelected')}</span>
          </button>
        </div>
      {/if}
    </div>
  {/if}

  <!-- Skip records list -->
  <ul class="m-0 p-0 list-none rounded-2xl border border-[var(--border-subtle)] bg-[var(--card-bg)] divide-y divide-[var(--border-subtle)] overflow-hidden">
    {#each filteredItems as item (item.trackKey)}
      {@const liked = isTrackLiked(item.songId, item.songName, item.artist)}
      {@const checked = selectedKeys.has(item.trackKey)}
      {@const isCurrent = Boolean(curTrack && String(curTrack.id) === String(item.songId) && playing)}
      <SkipRecordRow
        {item}
        {liked}
        {checked}
        {isCurrent}
        onToggleSelect={() => toggleSelect(item.trackKey)}
        onToggleLike={() => toggleLike(item.songId, item.songName, item.artist, { cover: item.coverUrl, filePath: item.filePath })}
        onPlay={() => handlePlay(item)}
        onArchive={() => (archiveTargets = [item])}
        onDelete={() => handleDeleteKeys([item.trackKey])}
      />
    {:else}
      <li class="py-12 px-4 text-center flex flex-col items-center gap-2 list-none">
        <SkipForward size={28} class="text-[var(--text-muted)] opacity-40" />
        <div class="text-xs font-semibold text-[var(--text-main)]">
          {skipRecordsState.items.length === 0 ? t('skip.emptyTitle') : t('skip.emptyFilterTitle')}
        </div>
        <div class="text-[11px] text-[var(--text-muted)] max-w-[360px] leading-relaxed">
          {skipRecordsState.items.length === 0 ? t('skip.emptyDesc') : t('skip.emptyFilterDesc')}
        </div>
      </li>
    {/each}
  </ul>
</div>

{#if archiveTargets}
  <SkipArchiveModal
    items={archiveTargets}
    onClose={() => (archiveTargets = null)}
    onDone={() => {
      selectedKeys = new Set();
      void loadSkipRecords({ sort: sortMode });
    }}
    {showToast}
  />
{/if}

{#if showClearConfirm}
  <Modal
    title={t('skip.clearConfirmTitle')}
    icon="🗑️"
    maxWidth="max-w-[380px]"
    zIndex="z-[100025]"
    onClose={() => (showClearConfirm = false)}
  >
    <p class="text-xs text-[var(--text-secondary)] leading-relaxed">{t('skip.clearConfirmDesc')}</p>
    {#snippet footer()}
      <button
        type="button"
        class="btn-secondary px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
        onclick={() => (showClearConfirm = false)}
      >
        {t('common.cancel')}
      </button>
      <button
        type="button"
        data-testid="btn-confirm-clear-skips"
        class="px-4 py-1.5 rounded-xl text-xs font-semibold cursor-pointer text-white bg-red-600 hover:bg-red-500"
        onclick={handleConfirmClearAll}
      >
        {t('common.clear')}
      </button>
    {/snippet}
  </Modal>
{/if}
