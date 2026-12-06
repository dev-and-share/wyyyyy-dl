<script lang="ts">
  import { tick } from 'svelte';
  import {
    allTracks,
    getFilteredTracks,
    pageSize,
    getTotalPages,
    getPlaylist,
    getPlaylistSearchKeyword,
    loadPlaylistDetail,
    recordPlaylistPlay,
    getPlaylistPlayCount,
    clearPlaylistPlayCount
  } from '../../lib/playlist.svelte';
  import { api } from '../../lib/api';
  import { formatArtist, DEFAULT_VINYL_COVER, formatCoverUrl, copyTextToClipboard } from '../../lib/utils';
  import PlaylistTrackFilter from '../PlaylistTrackFilter.svelte';
  import SlotBtn from '../SlotBtn.svelte';
  import TrackLikeBtn from '../TrackLikeBtn.svelte';
  import { isTrackLiked } from '../../lib/likeStore.svelte';
  import TrackSourceBadge from '../TrackSourceBadge.svelte';
  import AddToPlaylistModal from '../AddToPlaylistModal.svelte';
  import ForkPlaylistModal from '../ForkPlaylistModal.svelte';
  import RemoveFromPlaylistModal from '../RemoveFromPlaylistModal.svelte';
  import { cacheTrackToBrowser } from '../../lib/pwaCache.svelte';
  import { getTrackSourceStatus, getTrackPlayActionLabel, markSongDownloaded, isSameTrack } from '../../lib/trackStatus.svelte';
  import { isLocalPlaylist, cleanPlaylistDisplayName } from '../../lib/localPlaylistStore.svelte';
  import { downloadPlaylistTrack } from '../../lib/playlistTrackDownloadHelper';
  import { toPlayerTrack } from '../../lib/playerHelper';
  import { t } from '../../lib/i18n';
  import DesktopHeaderActions from './DesktopHeaderActions.svelte';
  import PlaylistDownloadDropdown from '../PlaylistDownloadDropdown.svelte';
  import { Play, HardDrive, Package, HeartCrack, Star, Search, Plus, Trash2, Loader2, Sparkles, TriangleAlert, Copy } from '@lucide/svelte';

  let {
    playlistId, playlistTrigger = 0, curTrack = null, playing = false, likedSet,
    downloadedSet = new Set<number>(), onBackToGallery, onToggleLike, onPlayQueue,
    onSong, onAlbum, onReveal, showToast
  } = $props<{
    playlistId: string; playlistTrigger?: number; curTrack?: any; playing?: boolean;
    likedSet: Set<number>; downloadedSet?: Set<number>; onBackToGallery: () => void;
    onToggleLike: (id: any, name?: string, artist?: string, extra?: any) => void; onPlayQueue: (tracks: any[], optionsOrIdx?: any) => void;
    onSong?: (id: string) => void; onAlbum?: (albumId: string) => void; onReveal?: (item: any) => void; showToast: (m: string, t?: string) => void;
  }>();
  let desktopCurPage = $state(1);
  let filteredTracks = $derived(getFilteredTracks());
  let totalPages = $derived(Math.max(1, Math.ceil(filteredTracks.length / pageSize)));
  let hasMore = $derived(desktopCurPage < totalPages);
  let paged = $derived(filteredTracks.slice(0, desktopCurPage * pageSize));
  let playlist = $derived(getPlaylist());
  let playCount = $derived(playlist?.id ? getPlaylistPlayCount(playlist.id) : 0);

  let sentinelEl = $state<HTMLElement | null>(null);
  let isLoadingNext = $state(false);
  let lastLoadTime = 0;

  function loadNextPage(isInitialAutoFill = false) {
    const now = Date.now();
    if (!hasMore || isLoadingNext || now - lastLoadTime < 150) return;
    isLoadingNext = true;
    lastLoadTime = now;
    desktopCurPage = Math.min(totalPages, desktopCurPage + 1);
    setTimeout(() => {
      isLoadingNext = false;
      if (isInitialAutoFill && desktopCurPage < 3) checkSentinel(true);
    }, 150);
  }

  function checkSentinel(isInitialAutoFill = false) {
    if (!sentinelEl || !hasMore || isLoadingNext) return;
    const rect = sentinelEl.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    if (rect.top <= vh + 200 && rect.bottom >= -50) {
      loadNextPage(isInitialAutoFill);
    }
  }

  let prevKeyword = $state(getPlaylistSearchKeyword());
  $effect(() => {
    const kw = getPlaylistSearchKeyword();
    if (kw !== prevKeyword) {
      prevKeyword = kw;
      desktopCurPage = 1;
    }
  });

  $effect(() => {
    if (desktopCurPage > totalPages) desktopCurPage = Math.max(1, totalPages);
  });

  $effect(() => {
    if (!sentinelEl || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) loadNextPage();
    }, { rootMargin: '200px' });
    observer.observe(sentinelEl);
    const scrollParent = sentinelEl.closest('.app-main-container') || window;
    const onScroll = () => checkSentinel();
    scrollParent.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    checkSentinel();
    return () => {
      observer.disconnect();
      scrollParent.removeEventListener('scroll', onScroll);
      window.removeEventListener('scroll', onScroll);
    };
  });

  let downloadedCount = $derived(allTracks.filter((t: any) => (downloadedSet && downloadedSet.has(Number(t.id))) || t.isLocal === true).length);
  let pendingCount = $derived(Math.max(0, allTracks.length - downloadedCount));
  let isCurrentPlaylistLoaded = $derived(!!playlist && String(playlist.id) === String(playlistId));

  let loadError = $state('');
  let showForkModal = $state(false);
  let cachingTrackId = $state<number | null>(null);
  let addToPlaylistSong = $state<{ id: number; name: string; artist: string } | null>(null);
  let removingTrack = $state<{ id: number | string; name: string; artist?: string } | null>(null);
  let lastSeenTrigger = -1;
  let lastSeenId = '';

  $effect(() => {
    const curId = playlistId;
    const curTrig = playlistTrigger;
    if (curId && (curId !== lastSeenId || curTrig !== lastSeenTrigger)) {
      lastSeenId = curId;
      lastSeenTrigger = curTrig;
      desktopCurPage = 1;
      loadData(curId);
    }
  });

  // 🌐 后端服务器恢复瞬间自动重取当前歌单详情（歌单列表由 App 全局监听统一恢复）
  $effect(() => {
    const onServerOnline = () => {
      if (lastSeenId) loadData(lastSeenId);
    };
    window.addEventListener('wyy:server-online', onServerOnline);
    return () => window.removeEventListener('wyy:server-online', onServerOnline);
  });

  async function loadData(id: string, force = false) {
    if (!id) return;
    loadError = '';
    try {
      await loadPlaylistDetail(id, force);
    } catch (e: any) {
      loadError = e?.message || t('playlist.getDetailFailed');
      showToast(loadError, 'error');
    }
  }

  async function handlePlayAll() {
    if (!allTracks.length) return;
    if (playlist?.id) recordPlaylistPlay(playlist.id);
    const queue = allTracks.map((item: any) => toPlayerTrack(item, { isLocal: getTrackSourceStatus(item.id, item.isLocal, curTrack).isLocal }));
    onPlayQueue(queue, { startIndex: 0, playlistId: playlist?.id, isExplicitTrack: false });
    showToast(t('playlist.playingPlaylistToast', { name: playlist?.name || t('playlist.title'), count: queue.length }), 'success', 2000);
  }

  async function handleDownloadAll() {
    if (!playlistId) return;
    try {
      await api.downloadPlaylist(playlistId);
      showToast(t('playlist.submittedBatchDownload'), 'success', 2000);
      window.dispatchEvent(new CustomEvent('wyy:download-submitted'));
    } catch (e: any) {
      showToast(t('download.requestFailed', { error: e?.message || e }), 'error');
    }
  }

  async function handleCache(item: any) {
    cachingTrackId = item.id;
    try {
      const res = await cacheTrackToBrowser({
        id: item.id, name: item.name, artist: formatArtist(item),
        cover: item.al?.picUrl || DEFAULT_VINYL_COVER, album: item.al?.name || item.album
      });
      showToast(res.msg || (res.success ? t('search.cachedToBrowser') : t('common.failed')), res.success ? 'success' : 'error');
    } catch (e: any) {
      showToast(t('search.cacheFailedWithMsg', { message: e?.message || e }), 'error');
    } finally {
      cachingTrackId = null;
    }
  }

  async function handleToggleSubscribe() {
    if (!playlist?.id) return;
    const nextSub = !playlist.subscribed;
    try {
      const res = await api.playlistSubscribe(String(playlist.id), nextSub);
      if (res?.code && res.code !== '000000') {
        return showToast(res.msg || (nextSub ? t('playlist.subscribeFailedRiskPrompt') : t('playlist.unsubscribeFailed')), 'warning', 5000);
      }
      playlist.subscribed = nextSub;
      showToast(nextSub ? t('playlist.subscribedSuccess', { name: playlist.name }) : t('playlist.unsubscribedSuccess', { name: playlist.name }), 'success');
      window.dispatchEvent(new CustomEvent('wyy:playlist-created'));
    } catch {
      showToast(t('playlist.operateExceptionPrompt'), 'warning', 4000);
    }
  }

  function handleForkSuccess(newId: string) {
    if (newId) loadData(newId);
  }

  async function handleCopyPlaylistId() {
    if (!playlist?.id) return;
    const idText = String(playlist.id);
    const ok = await copyTextToClipboard(idText);
    showToast(ok ? t('common.copiedWithLabel', { label: t('common.playlistId'), text: idText }) : t('common.copyFailedWithText', { text: idText }), ok ? 'success' : 'warning');
  }

  function handleClearPlayCount() {
    if (!playlist?.id) return;
    if (playCount <= 0) return showToast(t('playlist.playCountAlreadyZero'), 'info');
    if (window.confirm(t('playlist.confirmClearPlayCount', { name: cleanPlaylistDisplayName(playlist) }))) {
      clearPlaylistPlayCount(playlist.id);
      showToast(t('playlist.playCountClearedSuccess'), 'success');
    }
  }
</script>

<!-- 🖥️ PC 桌面端：歌单详情宽屏大表 (Detail View) -->
<div class="flex flex-col gap-2.5 select-none animate-fade-in" data-testid="desktop-playlist-detail">
  <!-- 1. 顶部面包屑导航与全局控制组 -->
  <div class="flex items-center justify-between gap-3 text-xs text-[var(--text-secondary)] min-h-[34px] pb-1 border-b border-[var(--border-subtle)]">
    <div class="flex items-center gap-2 min-w-0">
      <button
        type="button"
        data-testid="btn-back-gallery"
        class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--btn-secondary-bg)] hover:bg-[var(--btn-secondary-hover-bg)] text-[var(--text-main)] border border-[var(--btn-secondary-border)] cursor-pointer transition-colors font-medium shrink-0"
        onclick={onBackToGallery}
      >
        <span>←</span>
        <span>{isLocalPlaylist(playlistId) ? t('playlist.backToLocalPlaylists') : t('playlist.backToGallery')}</span>
      </button>
      <span class="opacity-40 shrink-0">/</span>
      <span class="truncate font-semibold text-[var(--text-main)]">{isCurrentPlaylistLoaded ? playlist.name : (loadError ? t('common.failed') : t('common.loading'))}</span>
    </div>

    <DesktopHeaderActions />
  </div>

  {#if isCurrentPlaylistLoaded}
    <!-- 2. 精致紧凑 Hero 横幅区 -->
    <div class="relative z-30 flex flex-col sm:flex-row items-start sm:items-center gap-4 p-3.5 sm:p-4 rounded-2xl bg-[var(--card-bg)] backdrop-blur-md border border-[var(--border-color)] shadow-sm">
      <img
        src={formatCoverUrl(playlist.coverImgUrl, 300)}
        alt={playlist.name}
        class="w-20 h-20 sm:w-24 sm:h-24 rounded-xl object-cover shadow-md shrink-0 border border-[var(--border-subtle)]"
      />
      <div class="flex-1 min-w-0 flex flex-col gap-1.5">
        <div class="flex items-center gap-2">
          {#if playlist.isLocal}
            <span class="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 inline-flex items-center gap-1">
              <HardDrive size={10} /> 本地歌单
            </span>
          {:else}
            <span class="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-red-500/20 text-red-400 border border-red-500/30">
              {t('playlist.title')}
            </span>
          {/if}
          <button type="button" data-testid="detail-copy-playlist-id" class="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-main)] bg-transparent border-none px-1.5 py-0.5 rounded-md hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer transition-colors" onclick={handleCopyPlaylistId} title={t('common.copy')}>
            <span>ID: {playlist.id}</span><Copy size={11} class="opacity-70" />
          </button>
        </div>
        <h1 class="text-lg sm:text-xl font-bold text-[var(--text-main)] truncate tracking-tight">
          {cleanPlaylistDisplayName(playlist)}
        </h1>
        <p class="text-xs text-[var(--text-secondary)] flex items-center gap-2 flex-wrap">
          <span>{t('playlist.creatorLabel', { creator: playlist.creator || t('playlist.defaultCreator') })}</span>
          <span>{t('playlist.songCountTotal', { count: allTracks.length })}</span>
          {#if allTracks.length > 0}
            <span class="text-[11px] opacity-85 flex items-center gap-1.5 ml-1">
              <span>{t('playlist.diskStats', { downloaded: downloadedCount, pending: pendingCount })}</span>
            </span>
          {/if}
          <button
            type="button"
            data-testid="detail-playcount-badge"
            class="text-[11px] px-2 py-0.5 rounded-full font-medium shrink-0 inline-flex items-center gap-1 cursor-pointer transition-all border select-none {playCount > 0 ? 'bg-amber-500/15 text-amber-400 hover:bg-amber-500/25 border-amber-500/30 active:scale-95' : 'bg-white/5 text-[var(--text-muted)] hover:bg-white/10 border-[var(--border-subtle)] active:scale-95'}"
            title={playCount > 0 ? `${t('myPlaylists.historyPlayTooltip', { count: playCount })} (${t('playlist.doubleClickToClear')})` : t('playlist.doubleClickToClear')}
            ondblclick={handleClearPlayCount}
          >
            {t('myPlaylists.historyPlayCount', { count: playCount })}
          </button>
        </p>

        <!-- 快捷操作按钮组 -->
        <div class="flex items-center gap-2 pt-0.5 flex-wrap">
          <button
            type="button"
            data-testid="btn-detail-play-all"
            class="btn-primary flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer shadow-sm"
            onclick={handlePlayAll}
          >
            <Play size={13} fill="currentColor" />
            <span>{t('playlist.playAll')}</span>
          </button>
          {#if !playlist.isLocal}
            <PlaylistDownloadDropdown
              playlistId={playlist.id}
              playlistName={playlist.name}
              {allTracks}
              {curTrack}
              isLocal={playlist.isLocal}
              dropdownMode="popover"
              onDownloadAllToPc={handleDownloadAll}
            />
          {/if}
          {#if playlist && !playlist.isLocal && !playlist.isCreator}
            <button
              type="button"
              data-testid="btn-detail-fork"
              class="btn-secondary flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer text-purple-400 hover:text-purple-300 border-purple-500/30 hover:border-purple-500/50"
              onclick={() => showForkModal = true}
              title={t('playlist.forkDesc')}
            >
              <Package size={13} /> <span>{t('playlist.forkTitle')}</span>
            </button>
            <button
              type="button"
              data-testid="btn-detail-subscribe"
              class="btn-secondary flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer {playlist.subscribed ? 'text-red-400 border-red-500/30' : ''}"
              onclick={handleToggleSubscribe}
              title={playlist.subscribed ? t('playlist.unsubscribeTooltip') : t('playlist.subscribeTooltip')}
            >
              {#if playlist.subscribed}<HeartCrack size={13} />{:else}<Star size={13} />{/if} <span>{playlist.subscribed ? t('playlist.unsubscribe') : t('playlist.subscribe')}</span>
            </button>
          {/if}
        </div>
      </div>
    </div>

    <!-- 歌单内歌曲过滤栏 -->
    <PlaylistTrackFilter />

    <!-- 3. 宽屏歌曲大表格 (流式平滑展开，表头吸顶，与外层视口完美契合) -->
    {#if filteredTracks.length === 0}
      <div class="py-16 text-center text-xs text-[var(--text-muted)] bg-[var(--card-bg)] rounded-2xl border border-dashed border-[var(--border-color)] p-8 flex flex-col items-center justify-center">
        <Search size={32} class="mb-2 opacity-40 text-[var(--text-muted)]" />
        <span>{t('playlist.notFoundSong', { kw: getPlaylistSearchKeyword() })}</span>
      </div>
    {:else}
      <div class="rounded-2xl bg-[var(--card-bg)] border border-[var(--border-color)] overflow-hidden shadow-sm flex flex-col">
        <div class="overflow-x-auto custom-table-scroll">
          <table class="w-full text-left border-collapse text-xs">
            <thead class="sticky top-0 z-10 bg-[var(--card-header-bg)] backdrop-blur-xl border-b border-[var(--border-color)] text-[var(--text-muted)]">
              <tr>
                <th class="w-12 py-3 pl-4 font-semibold">#</th>
                <th class="py-3 px-3 font-semibold">{t('search.tableTitle')}</th>
                <th class="py-3 px-3 font-semibold w-40">{t('common.artist')}</th>
                <th class="py-3 px-3 font-semibold w-44 hidden md:table-cell">{t('common.album')}</th>
                <th class="py-3 pr-4 text-right font-semibold w-56">{t('search.tableActions')}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--border-subtle)]">
              {#each paged as trackItem, i (trackItem.id)}
                {@const idx = i + 1}
                {@const isLocalPl = isLocalPlaylist(playlistId)}
                {@const artist = formatArtist(trackItem)}
                {@const status = getTrackSourceStatus(trackItem.id, Boolean(trackItem.isLocal && trackItem.filePath), curTrack, isLocalPl, trackItem.name, artist)}
                {@const isPlayingThis = isSameTrack(curTrack, trackItem)}
                <tr class="hover:bg-[var(--card-header-hover)] transition-colors group {isPlayingThis ? 'bg-red-500/10' : ''}">
                  <td class="py-2.5 pl-4 text-[var(--text-muted)] font-mono text-[11px]">
                    {#if isPlayingThis && playing}
                      <span class="text-red-500 animate-pulse">▶</span>
                    {:else}
                      {idx}
                    {/if}
                  </td>
                  <td class="py-2.5 px-3 min-w-0">
                    <div class="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        class="clickable-track-title cursor-pointer truncate font-semibold text-left bg-transparent border-none p-0 text-[var(--text-main)] hover:text-red-500 transition-colors max-w-xs xl:max-w-md"
                        title={t('playlist.viewSongDetails')}
                        onclick={() => onSong ? onSong(String(trackItem.id)) : onPlayQueue([toPlayerTrack(trackItem, { isLocal: status.isLocal })])}
                      >
                        {trackItem.name}
                      </button>
                      <TrackSourceBadge id={trackItem.id} name={trackItem.name} {artist} path={trackItem.filePath} item={trackItem} isServer={status.isServer} isPhone={status.isPhone} {curTrack} class="shrink-0" />
                      <TrackLikeBtn liked={isTrackLiked(trackItem.id, trackItem.name, artist)} onclick={() => onToggleLike(trackItem.id, trackItem.name, artist, trackItem)} />
                    </div>
                  </td>
                  <td class="py-2.5 px-3 text-[var(--text-secondary)] truncate">
                    {artist || t('common.variousArtists')}
                  </td>
                  <td class="py-2.5 px-3 text-[var(--text-muted)] truncate hidden md:table-cell">
                    {#if trackItem.al?.id && onAlbum}
                      <button type="button" class="text-left bg-transparent border-none p-0 text-[var(--text-muted)] hover:text-[var(--text-main)] cursor-pointer truncate max-w-[160px]" onclick={() => onAlbum?.(String(trackItem.al.id))}>
                        {trackItem.al.name || t('search.tab.song')}
                      </button>
                    {:else}
                      <span>{trackItem.al?.name || t('search.tab.song')}</span>
                    {/if}
                  </td>
                  <td class="py-2.5 pr-4 text-right whitespace-nowrap">
                    <div class="inline-flex items-center justify-end gap-1.5">
                      <SlotBtn playing={isPlayingThis && playing} onclick={() => onPlayQueue([toPlayerTrack(trackItem, { isLocal: status.isLocal })])}>
                        {getTrackPlayActionLabel({ isPlaying: isPlayingThis && playing, isLocal: status.isLocal, variant: 'desktop' })}
                      </SlotBtn>
                      {#if status.isServer}
                        <SlotBtn onclick={() => onReveal && onReveal({ id: trackItem.id, name: trackItem.name, artist, path: trackItem.filePath })}>{t('common.reveal')}</SlotBtn>
                      {:else}
                        <SlotBtn onclick={() => downloadPlaylistTrack(trackItem, playlistId, artist)}>{t('download.downloadSingle')}</SlotBtn>
                      {/if}
                      <SlotBtn onclick={() => handleCache(trackItem)}>
                        {status.isPhone ? t('search.cachedShort') : cachingTrackId === trackItem.id ? t('playlist.cachingBadge') : t('search.cacheShort')}
                      </SlotBtn>
                      {#if onSong}<SlotBtn onclick={() => onSong(String(trackItem.id))}>{t('playlist.detailBtn')}</SlotBtn>{/if}
                      <SlotBtn onclick={() => addToPlaylistSong = { id: trackItem.id, name: trackItem.name, artist }}><Plus size={12} strokeWidth={2.5} /></SlotBtn>
                      {#if playlist && (playlist.isCreator || !playlist.subscribed)}
                        <SlotBtn onclick={() => removingTrack = { id: trackItem.id, name: trackItem.name, artist }}><Trash2 size={12} /></SlotBtn>
                      {/if}
                    </div>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>

        <!-- 触底自动刷下一页哨兵与状态提示 -->
        <div
          bind:this={sentinelEl}
          data-testid="playlist-infinite-sentinel"
          class="flex flex-col items-center justify-center py-3.5 px-4 border-t border-[var(--border-color)] bg-[var(--card-bg)] text-xs text-[var(--text-secondary)] transition-all select-none"
        >
          {#if hasMore}
            <div class="flex items-center gap-2 text-[var(--text-secondary)] py-1">
              <Loader2 size={14} class="animate-spin text-red-500" />
              <span>{t('playlist.loadingMoreTracks', { loaded: paged.length, total: filteredTracks.length })}</span>
            </div>
          {:else}
            <div class="flex items-center gap-2 text-[var(--text-muted)] text-[11px] py-1">
              <Sparkles size={12} class="text-amber-400" />
              <span>{t('playlist.loadedAllTracks', { count: filteredTracks.length })}{#if getPlaylistSearchKeyword()}{t('playlist.filteredFromTotal', { count: allTracks.length })}{/if}</span>
            </div>
          {/if}
        </div>
      </div>
    {/if}
  {:else if loadError}
    <div class="py-16 text-center flex flex-col items-center justify-center gap-3 text-xs text-[var(--text-muted)] bg-[var(--card-bg)] rounded-2xl border border-[var(--border-color)] p-8 my-2 shadow-sm">
      <TriangleAlert size={32} class="text-amber-500" />
      <span class="text-sm font-semibold text-red-400">{loadError}</span>
      <div class="flex items-center gap-2 mt-2">
        <button
          type="button"
          class="btn-primary text-xs px-4 py-1.5 rounded-xl cursor-pointer"
          onclick={() => loadData(playlistId, true)}
        >
          {t('common.retry')}
        </button>
        <button
          type="button"
          class="btn-secondary text-xs px-4 py-1.5 rounded-xl cursor-pointer"
          onclick={onBackToGallery}
        >
          {isLocalPlaylist(playlistId) ? t('playlist.backToLocalPlaylists') : t('playlist.backToGallery')}
        </button>
      </div>
    </div>
  {:else}
    <div class="py-16 text-center flex flex-col items-center justify-center gap-3 text-xs text-[var(--text-muted)] bg-[var(--card-bg)] rounded-2xl border border-[var(--border-color)] p-8 my-2 shadow-sm">
      <Loader2 size={32} class="animate-spin text-red-500" />
      <span class="text-sm font-semibold text-[var(--text-main)]">{t('playlist.loadingContent')}</span>
      <span class="text-xs text-[var(--text-muted)] max-w-sm">{t('playlist.loadingLargeNotice')}</span>
    </div>
  {/if}

  {#if addToPlaylistSong}
    <AddToPlaylistModal song={addToPlaylistSong} onClose={() => addToPlaylistSong = null} {showToast} />
  {/if}

  {#if showForkModal && playlist}
    <ForkPlaylistModal
      playlistName={playlist.name} trackCount={allTracks.length} trackIds={allTracks.map((t: any) => t.id)}
      onClose={() => showForkModal = false} onSuccess={handleForkSuccess} {showToast}
    />
  {/if}

  {#if removingTrack && playlist}
    <RemoveFromPlaylistModal song={removingTrack} playlistId={playlist.id} playlistName={playlist.name} onClose={() => removingTrack = null} {showToast} />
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
