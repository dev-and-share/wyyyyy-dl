<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { Folder, Heart, Loader2, Monitor, Music, Plus, Trash2, AlertTriangle } from '@lucide/svelte';
  import Modal from './Modal.svelte';
  import CreatePlaylistModal from './CreatePlaylistModal.svelte';
  import { myPlaylists, loadMyPlaylists, isFavoritePlaylist } from '../lib/playlist.svelte';
  import { localPlaylistState, loadLocalPlaylists, createLocalPlaylist, cleanPlaylistDisplayName } from '../lib/localPlaylistStore.svelte';
  import { isTrackLiked } from '../lib/likeStore.svelte';
  import { isNeteaseSkipItem, type SkipRecordItem } from '../lib/player/skipRecords.svelte';
  import { batchMoveSkipItemsToPlaylist } from '../lib/player/skipBatchActions';
  import { t } from '../lib/i18n';

  let {
    items = [],
    onClose,
    onDone,
    showToast
  } = $props<{
    items: SkipRecordItem[];
    onClose: () => void;
    onDone?: () => void;
    showToast: (m: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  }>();

  const hasNeteaseItems = $derived(items.some(isNeteaseSkipItem));
  const hasNonNeteaseItems = $derived(items.some((i: SkipRecordItem) => !isNeteaseSkipItem(i)));
  const likedCountInSelection = $derived(
    items.filter((i: SkipRecordItem) => isTrackLiked(i.songId, i.songName, i.artist)).length
  );
  const hasSourcePlaylists = $derived(
    items.some((i: SkipRecordItem) => Boolean(i.sourcePlaylistId && i.sourcePlaylistId !== 'daily-recommend'))
  );

  let activeTab = $state<'netease' | 'local'>('netease');
  let selectedTargetId = $state<string>('');
  let removeFromLiked = $state(false);
  let removeFromSource = $state(false);
  let clearRecords = $state(true);
  let loading = $state(false);
  let submitting = $state(false);

  let showCreateNetease = $state(false);
  let showCreateLocal = $state(false);
  let newLocalName = $state('');
  let newLocalInputEl = $state<HTMLInputElement | null>(null);

  const createdNeteasePlaylists = $derived(
    myPlaylists.filter((p: any) => !p.subscribed && !isFavoritePlaylist(p))
  );
  const localPlaylists = $derived(
    localPlaylistState.playlists.filter((p) => p.id !== 'local_favorites')
  );

  $effect(() => {
    if (!hasNeteaseItems && hasNonNeteaseItems) {
      activeTab = 'local';
    }
  });

  onMount(async () => {
    removeFromLiked = likedCountInSelection > 0;
    loading = true;
    try {
      await Promise.allSettled([
        loadMyPlaylists('created'),
        loadLocalPlaylists()
      ]);
    } finally {
      loading = false;
    }
  });

  function switchTab(next: 'netease' | 'local') {
    if (activeTab === next) return;
    activeTab = next;
    selectedTargetId = '';
  }

  function toggleCreateLocal() {
    showCreateLocal = !showCreateLocal;
    if (showCreateLocal) {
      tick().then(() => newLocalInputEl?.focus());
    }
  }

  async function handleCreateLocal() {
    const trimmed = newLocalName.trim();
    if (!trimmed) return;
    const res = await createLocalPlaylist(trimmed);
    if (res.success && res.data) {
      selectedTargetId = res.data.id;
      newLocalName = '';
      showCreateLocal = false;
      showToast(t('skip.archive.createdLocal', { name: res.data.name }), 'success');
    } else {
      showToast(res.msg || t('skip.archive.createFailed'), 'warning');
    }
  }

  async function handleConfirmMove() {
    if (!selectedTargetId || submitting || items.length === 0) return;
    submitting = true;
    try {
      const res = await batchMoveSkipItemsToPlaylist(items, {
        targetPlaylistId: selectedTargetId,
        targetPlaylistType: activeTab,
        removeFromLiked,
        removeFromSourcePlaylist: removeFromSource,
        clearSkipRecords: clearRecords
      });

      if (res.added === 0 && res.failed > 0) {
        showToast(t('skip.archive.moveFailed'), 'error');
        return;
      }

      const parts: string[] = [t('skip.archive.addedCount', { count: res.added })];
      if (res.unliked > 0) parts.push(t('skip.archive.unlikedCount', { count: res.unliked }));
      if (res.removedFromSource > 0) parts.push(t('skip.archive.removedSourceCount', { count: res.removedFromSource }));
      if (res.clearedRecords > 0) parts.push(t('skip.archive.clearedCount', { count: res.clearedRecords }));
      if (res.skippedIncompatible > 0) parts.push(t('skip.archive.skippedLocalCount', { count: res.skippedIncompatible }));
      showToast(parts.join(' · '), res.failed > 0 ? 'warning' : 'success');
      onDone?.();
      onClose();
    } catch (e: any) {
      showToast(t('skip.archive.moveFailed') + ': ' + (e?.message || e), 'error');
    } finally {
      submitting = false;
    }
  }
</script>

<Modal
  title={t('skip.archive.title', { count: items.length })}
  icon="📦"
  maxWidth="max-w-[500px]"
  zIndex="z-[100020]"
  {onClose}
>
  <div class="flex flex-col gap-3">
    <!-- Target playlist type switcher -->
    <div class="flex items-center gap-1.5 p-1 rounded-xl bg-black/5 dark:bg-white/5">
      {#if hasNeteaseItems}
        <button
          type="button"
          class="flex-1 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border-none transition-all {activeTab === 'netease' ? 'bg-red-500 text-white shadow-sm' : 'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-main)]'}"
          onclick={() => switchTab('netease')}
        >
          {t('skip.archive.tabNetease')}
        </button>
      {/if}
      <button
        type="button"
        class="flex-1 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border-none transition-all {activeTab === 'local' ? 'bg-emerald-600 text-white shadow-sm' : 'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-main)]'}"
        onclick={() => switchTab('local')}
      >
        {t('skip.archive.tabLocal')}
      </button>
    </div>

    {#if activeTab === 'netease' && hasNonNeteaseItems}
      <div class="flex items-start gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-500">
        <AlertTriangle size={14} class="shrink-0 mt-0.5" />
        <span>{t('skip.archive.mixedSourceTip')}</span>
      </div>
    {/if}

    <!-- Header row + create button -->
    <div class="flex items-center justify-between px-0.5">
      <span class="text-xs font-medium text-[var(--text-secondary)]">{t('skip.archive.pickTarget')}</span>
      <button
        type="button"
        class="text-xs font-semibold text-emerald-500 hover:text-emerald-400 bg-transparent border-none cursor-pointer inline-flex items-center gap-1"
        onclick={() => (activeTab === 'netease' ? (showCreateNetease = true) : toggleCreateLocal())}
      >
        <Plus size={13} />
        <span>{t('skip.archive.createNew')}</span>
      </button>
    </div>

    {#if showCreateLocal && activeTab === 'local'}
      <div class="flex items-center gap-2 p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
        <input
          bind:this={newLocalInputEl}
          type="text"
          bind:value={newLocalName}
          placeholder={t('skip.archive.newPlaceholder')}
          class="flex-1 px-2.5 py-1.5 rounded-lg text-xs bg-[var(--input-bg)] text-[var(--text-main)] border border-[var(--input-border)] focus:outline-none focus:border-emerald-500"
          onkeydown={(e) => e.key === 'Enter' && handleCreateLocal()}
        />
        <button
          type="button"
          class="btn-primary text-xs px-3 py-1.5 rounded-lg font-semibold cursor-pointer whitespace-nowrap"
          onclick={handleCreateLocal}
        >
          {t('common.confirm')}
        </button>
      </div>
    {/if}

    <!-- Playlist picker list -->
    <div class="max-h-[210px] overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-black/[0.02] dark:bg-white/[0.02] divide-y divide-[var(--border-subtle)]">
      {#if loading}
        <div class="py-8 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
          <Loader2 size={14} class="animate-spin" />
          <span>{t('common.loading')}</span>
        </div>
      {:else if activeTab === 'netease'}
        {#each createdNeteasePlaylists as pl (pl.id)}
          {@const pid = String(pl.id)}
          {@const selected = selectedTargetId === pid}
          <button
            type="button"
            data-testid="archive-target-{pid}"
            class="w-full flex items-center gap-2.5 px-3 py-2 text-left border-none cursor-pointer transition-colors {selected ? 'bg-red-500/15 text-[var(--text-main)]' : 'bg-transparent hover:bg-black/5 dark:hover:bg-white/5 text-[var(--text-main)]'}"
            onclick={() => (selectedTargetId = pid)}
          >
            <div class="w-8 h-8 rounded-lg bg-red-500/10 text-red-500 flex items-center justify-center shrink-0">
              <Music size={15} />
            </div>
            <div class="flex-1 min-w-0">
              <div class="text-xs font-semibold truncate">{pl.name}</div>
              <div class="text-[10px] text-[var(--text-muted)]">{pl.trackCount || 0} {t('common.unit.tracks')}</div>
            </div>
            {#if selected}
              <span class="w-2.5 h-2.5 rounded-full bg-red-500 shrink-0"></span>
            {/if}
          </button>
        {:else}
          <div class="py-6 text-center text-xs text-[var(--text-muted)]">{t('skip.archive.emptyNetease')}</div>
        {/each}
      {:else}
        {#each localPlaylists as pl (pl.id)}
          {@const selected = selectedTargetId === pl.id}
          <button
            type="button"
            data-testid="archive-target-{pl.id}"
            class="w-full flex items-center gap-2.5 px-3 py-2 text-left border-none cursor-pointer transition-colors {selected ? 'bg-emerald-500/15 text-[var(--text-main)]' : 'bg-transparent hover:bg-black/5 dark:hover:bg-white/5 text-[var(--text-main)]'}"
            onclick={() => (selectedTargetId = pl.id)}
          >
            <div class="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-500 flex items-center justify-center shrink-0">
              <Monitor size={15} />
            </div>
            <div class="flex-1 min-w-0">
              <div class="text-xs font-semibold truncate">{cleanPlaylistDisplayName(pl)}</div>
              <div class="text-[10px] text-[var(--text-muted)]">{pl.trackCount || 0} {t('common.unit.tracks')}</div>
            </div>
            {#if selected}
              <span class="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0"></span>
            {/if}
          </button>
        {:else}
          <div class="py-6 text-center text-xs text-[var(--text-muted)]">{t('skip.archive.emptyLocal')}</div>
        {/each}
      {/if}
    </div>

    <!-- Post-move cleanup options -->
    <div class="space-y-1.5 pt-1">
      {#if likedCountInSelection > 0}
        <label class="flex items-center justify-between px-2.5 py-2 rounded-xl border border-[var(--border-subtle)] bg-black/[0.02] dark:bg-white/[0.02] cursor-pointer select-none">
          <span class="inline-flex items-center gap-2 text-xs text-[var(--text-main)]">
            <Heart size={14} class="text-red-500 shrink-0" />
            <span>{t('skip.archive.optUnlike', { count: likedCountInSelection })}</span>
          </span>
          <input type="checkbox" bind:checked={removeFromLiked} class="w-4 h-4 accent-red-500 cursor-pointer" />
        </label>
      {/if}

      {#if hasSourcePlaylists}
        <label class="flex items-center justify-between px-2.5 py-2 rounded-xl border border-[var(--border-subtle)] bg-black/[0.02] dark:bg-white/[0.02] cursor-pointer select-none">
          <span class="inline-flex items-center gap-2 text-xs text-[var(--text-main)]">
            <Folder size={14} class="text-amber-500 shrink-0" />
            <span>{t('skip.archive.optRemoveSource')}</span>
          </span>
          <input type="checkbox" bind:checked={removeFromSource} class="w-4 h-4 accent-amber-500 cursor-pointer" />
        </label>
      {/if}

      <label class="flex items-center justify-between px-2.5 py-2 rounded-xl border border-[var(--border-subtle)] bg-black/[0.02] dark:bg-white/[0.02] cursor-pointer select-none">
        <span class="inline-flex items-center gap-2 text-xs text-[var(--text-main)]">
          <Trash2 size={14} class="text-sky-500 shrink-0" />
          <span>{t('skip.archive.optClearRecords')}</span>
        </span>
        <input type="checkbox" bind:checked={clearRecords} class="w-4 h-4 accent-sky-500 cursor-pointer" />
      </label>
    </div>
  </div>

  {#snippet footer()}
    <button
      type="button"
      class="btn-secondary px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
      disabled={submitting}
      onclick={onClose}
    >
      {t('common.cancel')}
    </button>
    <button
      type="button"
      data-testid="btn-confirm-archive"
      class="px-4 py-1.5 rounded-xl text-xs font-semibold cursor-pointer text-white bg-emerald-600 hover:bg-emerald-500 active:scale-95 transition-all shadow-sm inline-flex items-center gap-1.5 disabled:opacity-50"
      disabled={!selectedTargetId || submitting}
      onclick={handleConfirmMove}
    >
      {#if submitting}
        <Loader2 size={13} class="animate-spin" />
        <span>{t('skip.archive.moving')}</span>
      {:else}
        <span>{t('skip.archive.confirmBtn')}</span>
      {/if}
    </button>
  {/snippet}
</Modal>

{#if showCreateNetease}
  <CreatePlaylistModal
    onClose={() => (showCreateNetease = false)}
    onSuccess={(plId?: string) => {
      showCreateNetease = false;
      if (plId) {
        selectedTargetId = String(plId);
      }
      void loadMyPlaylists('created');
    }}
  />
{/if}
