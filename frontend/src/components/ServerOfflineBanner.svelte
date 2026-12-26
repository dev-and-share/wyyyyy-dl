<script lang="ts">
  import { WifiOff, RefreshCw, Play } from '@lucide/svelte';
  import { serverStatus, probeServer } from '../lib/serverStatus.svelte';
  import { forceOfflineState, setForceOffline } from '../lib/forceOffline.svelte';
  import { cachedSongIdSet } from '../lib/library/pwaCache.svelte';
  import { scanBrowserCache, toBrowserTrack } from '../lib/library/browserCacheHelper';
  import type { SetQueueOptions } from '../lib/player/playerStore.svelte';
  import type { Track } from '../lib/types';
  import { showToast } from '../lib/toast.svelte';
  import { t } from '../lib/i18n';

  let {
    onPlayQueue
  }: {
    onPlayQueue?: (tracks: Track[], optionsOrIdx?: number | SetQueueOptions) => void;
  } = $props();

  let probing = $state(false);
  let loadingOffline = $state(false);
  let prevStatus = serverStatus.status;
  let hasOfflineTracks = $derived(cachedSongIdSet.size > 0);

  // 🌐 状态切换时弹出一次性 Toast：离线告知原因，恢复告知重连成功
  $effect(() => {
    const s = serverStatus.status;
    if (s === prevStatus) return;
    const was = prevStatus;
    prevStatus = s;
    if (s === 'offline' && was !== 'offline') {
      showToast(
        serverStatus.reason === 'device-offline' ? t('error.deviceOfflineToast') : t('error.serverOfflineToast'),
        'error',
        5000
      );
    } else if (s === 'online' && was === 'offline') {
      showToast(t('error.serverOnlineToast'), 'success', 3000);
    }
  });

  async function handleRetry() {
    if (probing) return;
    probing = true;
    try {
      await probeServer();
    } finally {
      probing = false;
    }
  }

  async function handlePlayOffline() {
    if (loadingOffline || !onPlayQueue) return;
    loadingOffline = true;
    try {
      const { list } = await scanBrowserCache();
      if (list.length === 0) {
        showToast(t('cache.noOfflineCacheOnDevice'), 'info', 2000);
        return;
      }
      const queue = list.map(toBrowserTrack);
      onPlayQueue(queue, { startIndex: 0, forceReplace: true });
      showToast(t('cache.startedPlayingAll', { count: queue.length }), 'success', 2000);
    } catch (e: any) {
      showToast(t('cache.scanFailed', { error: e?.message || e }), 'error');
    } finally {
      loadingOffline = false;
    }
  }
</script>

{#if forceOfflineState.enabled}
  <!-- 📴 强制离线模式状态条 -->
  <div class="w-full max-w-[1400px] mx-auto px-3 sm:px-4 md:px-4 pt-2">
    <div
      data-testid="force-offline-banner"
      class="w-full flex flex-wrap items-center gap-2.5 rounded-xl border px-3 py-2.5 text-xs sm:text-sm font-medium
             bg-amber-500/10 border-amber-500/35 text-amber-700 dark:text-amber-300"
      role="status"
    >
      <WifiOff size={16} class="shrink-0" />
      <span class="flex-1 min-w-[180px] leading-relaxed">
        {t('error.forceOfflineBanner')}
      </span>
      <div class="shrink-0 flex items-center gap-2">
        {#if hasOfflineTracks && onPlayQueue}
          <button
            type="button"
            data-testid="play-offline-shortcut"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-emerald-500/40
                   bg-emerald-500/15 text-emerald-700 dark:text-emerald-300
                   hover:bg-emerald-500/25 active:scale-95 transition-all cursor-pointer disabled:opacity-50"
            onclick={handlePlayOffline}
            disabled={loadingOffline}
          >
            <Play size={13} class={loadingOffline ? 'animate-pulse' : 'fill-current'} />
            {t('error.playOfflineTracks')}
          </button>
        {/if}
        <button
          type="button"
          data-testid="btn-disable-force-offline"
          class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-amber-500/40
                 hover:bg-amber-500/20 active:scale-95 transition-all cursor-pointer"
          onclick={() => {
            setForceOffline(false);
            showToast(t('settings.forceOfflineDisabledToast'), 'info', 2500);
          }}
        >
          {t('error.disableForceOffline')}
        </button>
      </div>
    </div>
  </div>
{:else if serverStatus.status === 'offline'}
  <!-- 🚨 后端失联全局横幅：对齐主内容区最大宽度与水平内边距，提供重连与离线缓存一键起播入口 -->
  <div class="w-full max-w-[1400px] mx-auto px-3 sm:px-4 md:px-4 pt-2">
    <div
      class="w-full flex flex-wrap items-center gap-2.5 rounded-xl border px-3 py-2.5 text-xs sm:text-sm font-medium
             bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-300"
      role="alert"
    >
      <WifiOff size={16} class="shrink-0" />
      <span class="flex-1 min-w-[180px] leading-relaxed">
        {serverStatus.reason === 'device-offline' ? t('error.deviceOffline') : t('error.serverOffline')}
      </span>
      <div class="shrink-0 flex items-center gap-2">
        {#if hasOfflineTracks && onPlayQueue}
          <button
            type="button"
            data-testid="play-offline-shortcut"
            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-emerald-500/40
                   bg-emerald-500/15 text-emerald-700 dark:text-emerald-300
                   hover:bg-emerald-500/25 active:scale-95 transition-all cursor-pointer disabled:opacity-50"
            onclick={handlePlayOffline}
            disabled={loadingOffline}
          >
            <Play size={13} class={loadingOffline ? 'animate-pulse' : 'fill-current'} />
            {t('error.playOfflineTracks')}
          </button>
        {/if}
        <button
          type="button"
          class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-rose-500/40
                 hover:bg-rose-500/15 active:scale-95 transition-all cursor-pointer disabled:opacity-50"
          onclick={handleRetry}
          disabled={probing}
        >
          <RefreshCw size={13} class={probing ? 'animate-spin' : ''} />
          {t('common.retry')}
        </button>
      </div>
    </div>
  </div>
{/if}
