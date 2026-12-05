<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../../lib/api';
  import {
    formatArtist,
    DEFAULT_VINYL_COVER,
    formatCoverUrl,
    formatPublishTime,
    getApiCache,
    setApiCache
  } from '../../lib/utils';
  import {
    buildPlayQueueItem,
    submitSingleTrackDownload,
    cacheSingleTrack,
    batchCacheTracks
  } from '../../lib/trackActions';
  import SlotBtn from '../SlotBtn.svelte';
  import TrackLikeBtn from '../TrackLikeBtn.svelte';
  import TrackSourceBadge from '../TrackSourceBadge.svelte';
  import AddToPlaylistModal from '../AddToPlaylistModal.svelte';
  import { getTrackSourceStatus, isSameTrack } from '../../lib/trackStatus.svelte';
  import { t } from '../../lib/i18n';
  import DesktopHeaderActions from './DesktopHeaderActions.svelte';
  import { Loader2, Zap, HardDrive, Pause, Play, Download, Plus, FolderOpen } from '@lucide/svelte';

  let {
    albumId,
    curTrack = null,
    playing = false,
    likedSet = new Set<number>(),
    onBackToSearch,
    onToggleLike,
    onPlayQueue,
    onSong,
    onReveal,
    showToast
  } = $props<{
    albumId: string;
    curTrack?: any;
    playing?: boolean;
    likedSet?: Set<number>;
    onBackToSearch: () => void;
    onToggleLike?: (id: number, name: string, artist?: string) => void;
    onPlayQueue?: (tracks: any[], idx?: number) => void;
    onSong?: (songId: string) => void;
    onReveal?: (item: any) => void;
    showToast: (m: string, t?: string, d?: number) => void;
  }>();

  let albumData = $state<any>(null);
  let loading = $state(false);
  let cachingBatch = $state(false);
  let cachingTrackId = $state<number | null>(null);
  let addToPlaylistSong = $state<{ id: number; name: string; artist: string } | null>(null);

  let curAlbum = $derived(albumData?.album || albumData);
  let songs = $derived<any[]>(curAlbum?.songs || albumData?.songs || []);
  let albumArtist = $derived(formatArtist(curAlbum?.artist || curAlbum?.artists) || t('common.unknownArtist'));
  let albumCover = $derived(curAlbum?.coverImgUrl || curAlbum?.picUrl || DEFAULT_VINYL_COVER);

  onMount(() => {
    if (albumId) loadAlbum(albumId);
  });

  $effect(() => {
    if (albumId && String(curAlbum?.id) !== String(albumId)) {
      loadAlbum(albumId);
    }
  });

  async function loadAlbum(id: string) {
    if (!id) return;
    const cacheKey = 'album_' + id;
    const cached = getApiCache(cacheKey);
    if (cached?.data) {
      albumData = cached.data;
    } else {
      loading = true;
    }

    try {
      const res = await api.album(id);
      loading = false;
      if (res?.code && res.code !== '000000') {
        showToast(res.msg || t('album.fetchFailed'), 'warning');
        return;
      }
      const raw = res?.data || res;
      const albumInfo = raw?.album || raw;
      const normalized = {
        ...albumInfo,
        songs: albumInfo?.songs || raw?.songs || []
      };
      albumData = normalized;
      setApiCache(cacheKey, normalized);
    } catch (e: any) {
      loading = false;
      showToast(t('album.fetchFailedWithMsg', { message: e?.message || e }), 'error');
    }
  }

  function playTrackList(startIdx = 0) {
    if (!songs.length || !onPlayQueue) return;
    const queue = songs.map((s: any) =>
      buildPlayQueueItem(s, { fallbackArtist: albumArtist, fallbackCover: albumCover, curTrack })
    );
    onPlayQueue(queue, startIdx);
  }

  async function handleDownloadFullAlbum() {
    if (!albumId) return;
    try {
      await api.downloadAlbum(String(curAlbum?.id || albumId));
      showToast(t('album.submittedDownload'), 'success');
      window.dispatchEvent(new CustomEvent('wyy:download-submitted'));
    } catch (e: any) {
      showToast(t('album.submitDownloadFailed', { message: e?.message || e }), 'error');
    }
  }

  async function handleBatchCache() {
    if (!songs.length) return;
    cachingBatch = true;
    showToast(t('artist.cachingBatchStart', { name: curAlbum?.name || t('common.album') }), 'info', 2000);
    const items = songs.map((s: any) => ({
      id: s.id,
      name: s.name,
      artist: formatArtist(s.artist || s.ar || s.artists || albumArtist),
      cover: s.picUrl || s.al?.picUrl || albumCover,
      album: curAlbum?.name || ''
    }));
    const successCount = await batchCacheTracks(items);
    cachingBatch = false;
    showToast(t('artist.cachingBatchComplete', { success: successCount, total: songs.length }), 'success');
  }

  async function handleCacheTrack(s: any) {
    cachingTrackId = s.id;
    try {
      await cacheSingleTrack(
        {
          id: s.id,
          name: s.name,
          artist: formatArtist(s.artist || s.ar || s.artists || albumArtist),
          cover: s.picUrl || s.al?.picUrl || albumCover,
          album: curAlbum?.name || ''
        },
        showToast
      );
    } finally {
      cachingTrackId = null;
    }
  }
</script>

<div class="flex flex-col gap-2.5 select-none animate-fade-in" data-testid="desktop-album-detail">
  <!-- 1. 顶部面包屑导航 -->
  <div class="flex items-center justify-between gap-3 text-xs text-[var(--text-secondary)] min-h-[34px] pb-1 border-b border-[var(--border-subtle)]">
    <div class="flex items-center gap-2 min-w-0">
      <button
        type="button"
        data-testid="btn-back-search"
        class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--btn-secondary-bg)] hover:bg-[var(--btn-secondary-hover-bg)] text-[var(--text-main)] border border-[var(--btn-secondary-border)] cursor-pointer transition-colors font-medium shrink-0"
        onclick={onBackToSearch}
      >
        <span>←</span>
        <span>{t('artist.backToSearch')}</span>
      </button>
      <span class="opacity-40 shrink-0">/</span>
      <span class="truncate font-semibold text-[var(--text-main)]">
        {curAlbum?.name || t('search.albumDetail')} (ID: {albumId})
      </span>
    </div>

    <DesktopHeaderActions />
  </div>

  {#if loading && !curAlbum}
    <div class="py-20 text-center flex flex-col items-center gap-3 text-xs text-[var(--text-muted)]">
      <Loader2 size={32} class="animate-spin text-red-500" />
      <span>{t('album.fetching')}</span>
    </div>
  {:else if curAlbum}
    <!-- 2. Hero 横幅区 -->
    <div class="flex flex-col sm:flex-row items-start sm:items-center gap-4 p-3.5 sm:p-4 rounded-2xl bg-[var(--card-bg)] backdrop-blur-md border border-[var(--border-color)] shadow-sm">
      <div class="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl overflow-hidden shadow-md shrink-0 border border-[var(--border-subtle)] bg-black/20">
        <img
          src={formatCoverUrl(albumCover, 300)}
          alt={curAlbum.name || t('album.unknown')}
          class="w-full h-full object-cover"
        />
      </div>
      <div class="flex-1 min-w-0 flex flex-col gap-1.5">
        <div class="flex items-center gap-2">
          <span class="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-blue-500/20 text-blue-400 border border-blue-500/30">
            {t('common.album')}
          </span>
          <span class="text-xs text-[var(--text-muted)] font-mono">ID: {curAlbum.id || albumId}</span>
        </div>
        <h1 class="text-lg sm:text-xl font-bold text-[var(--text-main)] truncate tracking-tight">
          {curAlbum.name || t('album.unknown')}
        </h1>
        <p class="text-xs text-[var(--text-secondary)] flex items-center gap-3 flex-wrap">
          <span>{t('album.artistColon', { artist: albumArtist })}</span>
          <span>{t('album.publishTimeColon', { time: formatPublishTime(curAlbum.publishTime) })}</span>
          <span>{t('album.containsTracks', { count: songs.length })}</span>
        </p>

        <!-- 快捷操作按钮组 -->
        <div class="flex items-center gap-2 pt-0.5 flex-wrap">
          <button
            type="button"
            data-testid="btn-album-play-all"
            class="btn-primary flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer shadow-sm"
            onclick={() => playTrackList(0)}
          >
            <span>{t('album.playAlbum')}</span>
          </button>
          <button
            type="button"
            data-testid="btn-album-download-all"
            class="btn-secondary flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
            onclick={handleDownloadFullAlbum}
          >
            <HardDrive size={13} />
            <span>{t('album.downloadFull')}</span>
          </button>
          <button
            type="button"
            class="btn-secondary flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
            disabled={cachingBatch}
            onclick={handleBatchCache}
            title={t('artist.cacheTooltip')}
          >
            {#if cachingBatch}
              <Loader2 size={13} class="animate-spin" />
            {:else}
              <Zap size={13} />
            {/if}
            <span>{cachingBatch ? t('artist.caching') : t('artist.offlineCache')}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- 3. 专辑曲目宽屏表格 -->
    <div class="rounded-2xl bg-[var(--card-bg)] border border-[var(--border-color)] overflow-hidden shadow-sm flex flex-col">
      <div class="px-4 py-2.5 border-b border-[var(--border-color)] text-xs font-semibold text-[var(--text-secondary)]">
        {t('album.trackListHeader', { count: songs.length })}
      </div>
      <div class="overflow-x-auto max-h-[calc(100vh-355px)] min-h-[240px] overflow-y-auto custom-table-scroll">
        <table class="w-full table-fixed text-left border-collapse text-xs">
          <thead class="sticky top-0 z-10 bg-[var(--card-header-bg)] backdrop-blur-xl border-b border-[var(--border-color)] text-[var(--text-muted)]">
            <tr>
              <th class="w-12 py-3 pl-4 font-semibold">#</th>
              <th class="py-3 px-3 font-semibold">{t('search.tableTitle')}</th>
              <th class="py-3 px-3 font-semibold w-40 lg:w-52">{t('common.artist')}</th>
              <th class="py-3 pr-4 text-right font-semibold w-48">{t('search.tableActions')}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-[var(--border-subtle)]">
            {#each songs as s, idx (s.id)}
              {@const artistName = formatArtist(s.artist || s.ar || s.artists || albumArtist)}
              {@const status = getTrackSourceStatus(s.id, s.isLocal, curTrack)}
              {@const isPlayingThis = isSameTrack(curTrack, s)}
              <tr class="hover:bg-[var(--card-header-hover)] transition-colors group {isPlayingThis ? 'bg-red-500/10' : ''}">
                <td class="py-2.5 pl-4 text-[var(--text-muted)] font-mono text-[11px] w-12">
                  {#if isPlayingThis && playing}
                    <span class="text-red-500 animate-pulse">▶</span>
                  {:else}
                    {idx + 1}
                  {/if}
                </td>
                <td class="py-2.5 px-3 min-w-0">
                  <div class="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      class="font-semibold text-[var(--text-main)] truncate max-w-[240px] xl:max-w-lg group-hover:text-red-400 transition-colors bg-transparent border-none p-0 cursor-pointer text-left"
                      onclick={() => onSong ? onSong(String(s.id)) : (onPlayQueue && onPlayQueue([buildPlayQueueItem(s, { fallbackArtist: albumArtist, fallbackCover: albumCover, curTrack })]))}
                    >
                      {s.name}
                    </button>
                    <TrackSourceBadge
                      id={s.id}
                      name={s.name}
                      artist={artistName}
                      path={s.filePath}
                      item={s}
                      isLocal={s.isLocal}
                      {curTrack}
                      class="shrink-0"
                    />
                    {#if onToggleLike}
                      <TrackLikeBtn liked={likedSet.has(Number(s.id))} onclick={() => onToggleLike(Number(s.id), s.name, artistName)} />
                    {/if}
                  </div>
                </td>
                <td class="py-2.5 px-3 text-[var(--text-secondary)] truncate w-40 lg:w-52" title={artistName}>
                  {artistName || t('common.variousArtists')}
                </td>
                <td class="py-2.5 pr-4 text-right w-48">
                  <div class="inline-flex items-center gap-1.5 justify-end">
                    <SlotBtn
                      onclick={() => onPlayQueue && onPlayQueue([buildPlayQueueItem(s, { fallbackArtist: albumArtist, fallbackCover: albumCover, curTrack })])}
                      title={isPlayingThis && playing ? t('player.pause') : t('search.listenNow')}
                    >
                      {#if isPlayingThis && playing}
                        <Pause size={12} fill="currentColor" />
                      {:else}
                        <Play size={12} fill="currentColor" />
                      {/if}
                    </SlotBtn>
                    <SlotBtn
                      onclick={() => submitSingleTrackDownload(String(s.id), s.name, showToast)}
                      title={t('search.downloadTrackToServer')}
                    >
                      <Download size={12} />
                    </SlotBtn>
                    <SlotBtn
                      onclick={() => addToPlaylistSong = { id: Number(s.id), name: s.name, artist: artistName }}
                      title={t('playlist.addTo')}
                    >
                      <Plus size={12} strokeWidth={2.5} />
                    </SlotBtn>
                    <SlotBtn
                      onclick={() => handleCacheTrack(s)}
                      title={t('search.cacheToBrowserTooltip')}
                    >
                      {#if cachingTrackId === s.id}
                        <Loader2 size={12} class="animate-spin text-red-500" />
                      {:else}
                        <Zap size={12} />
                      {/if}
                    </SlotBtn>
                    {#if status.isServer && onReveal}
                      <SlotBtn
                        onclick={() => onReveal({ id: s.id, name: s.name, artist: artistName })}
                        title={t('player.revealOnDisk')}
                      >
                        <FolderOpen size={12} />
                      </SlotBtn>
                    {/if}
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>
  {/if}

  {#if addToPlaylistSong}
    <AddToPlaylistModal
      song={addToPlaylistSong}
      onClose={() => addToPlaylistSong = null}
      {showToast}
    />
  {/if}
</div>

<style>
  .custom-table-scroll::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }
  .custom-table-scroll::-webkit-scrollbar-thumb {
    background: var(--border-color, rgba(255, 255, 255, 0.15));
    border-radius: 4px;
  }
</style>
