<script lang="ts">
  import { WifiOff, RefreshCw } from '@lucide/svelte';
  import { serverStatus, probeServer } from '../lib/serverStatus.svelte';
  import { showToast } from '../lib/toast.svelte';
  import { t } from '../lib/i18n';

  let probing = $state(false);
  let prevStatus = serverStatus.status;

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
</script>

{#if serverStatus.status === 'offline'}
  <!-- 🚨 后端失联全局横幅：对齐主内容区最大宽度与水平内边距，明确告知原因并提供手动重连入口 -->
  <div class="w-full max-w-[1400px] mx-auto px-3 sm:px-4 md:px-4 pt-2">
    <div
      class="w-full flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-xs sm:text-sm font-medium
             bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-300"
      role="alert"
    >
      <WifiOff size={16} class="shrink-0" />
      <span class="flex-1 min-w-0 leading-relaxed">
        {serverStatus.reason === 'device-offline' ? t('error.deviceOffline') : t('error.serverOffline')}
      </span>
      <button
        type="button"
        class="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-rose-500/40
               hover:bg-rose-500/15 active:scale-95 transition-all cursor-pointer disabled:opacity-50"
        onclick={handleRetry}
        disabled={probing}
      >
        <RefreshCw size={13} class={probing ? 'animate-spin' : ''} />
        {t('common.retry')}
      </button>
    </div>
  </div>
{/if}