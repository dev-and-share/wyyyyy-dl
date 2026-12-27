<script lang="ts">
  import { Cpu } from '@lucide/svelte';
  import { t } from '../../lib/i18n';
  import {
    playbackEngineConfig,
    setPlaybackEngineMode,
    type PlaybackEngineMode
  } from '../../lib/player/engineConfig.svelte';

  let { showToast = () => {} } = $props<{
    showToast?: (msg: string, type?: 'info' | 'success' | 'warning' | 'error', dur?: number) => void;
  }>();

  const ENGINE_OPTIONS: Array<{
    id: PlaybackEngineMode;
    nameKey: 'settings.engineMode.nativeCacheV11.name' | 'settings.engineMode.nativeCache.name' | 'settings.engineMode.osDirect.name' | 'settings.engineMode.cleanA2dp.name' | 'settings.engineMode.legacyF3.name';
    descKey: 'settings.engineMode.nativeCacheV11.desc' | 'settings.engineMode.nativeCache.desc' | 'settings.engineMode.osDirect.desc' | 'settings.engineMode.cleanA2dp.desc' | 'settings.engineMode.legacyF3.desc';
    recommended?: boolean;
  }> = [
    {
      id: 'native-cache-v11',
      nameKey: 'settings.engineMode.nativeCacheV11.name',
      descKey: 'settings.engineMode.nativeCacheV11.desc',
      recommended: true
    },
    {
      id: 'native-cache',
      nameKey: 'settings.engineMode.nativeCache.name',
      descKey: 'settings.engineMode.nativeCache.desc'
    },
    {
      id: 'os-direct',
      nameKey: 'settings.engineMode.osDirect.name',
      descKey: 'settings.engineMode.osDirect.desc'
    },
    {
      id: 'clean-a2dp',
      nameKey: 'settings.engineMode.cleanA2dp.name',
      descKey: 'settings.engineMode.cleanA2dp.desc'
    },
    {
      id: 'legacy-f3',
      nameKey: 'settings.engineMode.legacyF3.name',
      descKey: 'settings.engineMode.legacyF3.desc'
    }
  ];

  function handleSelect(mode: PlaybackEngineMode, label: string) {
    if (playbackEngineConfig.mode === mode) return;
    setPlaybackEngineMode(mode);
    showToast(t('settings.engineMode.switchedToast', { mode: label }), 'success', 2200);
  }
</script>

<div class="p-3.5 rounded-2xl bg-[var(--nav-tabs-bg)] border border-[var(--border-color)] flex flex-col gap-2.5">
  <div class="flex flex-col gap-0.5 min-w-0">
    <span class="font-semibold text-sm text-[var(--text-main)] inline-flex items-center gap-1.5">
      <Cpu size={14} class="text-[var(--primary-color)]" />
      <span>{t('settings.engineMode.title')}</span>
    </span>
    <span class="text-xs text-[var(--text-secondary)]">{t('settings.engineMode.desc')}</span>
  </div>

  <div class="flex flex-col gap-1.5 pt-1">
    {#each ENGINE_OPTIONS as opt (opt.id)}
      {@const active = playbackEngineConfig.mode === opt.id}
      <button
        type="button"
        data-testid="btn-engine-mode-{opt.id}"
        aria-pressed={active}
        class="w-full text-left p-2.5 rounded-xl border transition-all cursor-pointer flex flex-col gap-0.5 {active ? 'bg-red-500/12 border-red-500/50 text-[var(--text-main)] shadow-sm' : 'bg-[var(--card-bg)] border-[var(--border-color)] text-[var(--text-secondary)] hover:text-[var(--text-main)] hover:border-[var(--primary-color)]/30'}"
        onclick={() => handleSelect(opt.id, t(opt.nameKey))}
      >
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-bold {active ? 'text-red-500 dark:text-red-400' : 'text-[var(--text-main)]'}">
            {t(opt.nameKey)}
          </span>
          <div class="flex items-center gap-1.5 shrink-0">
            {#if opt.recommended}
              <span class="px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[10px] font-semibold">
                {t('settings.engineMode.recommended')}
              </span>
            {/if}
            {#if active}
              <span class="w-2 h-2 rounded-full bg-red-500"></span>
            {/if}
          </div>
        </div>
        <span class="text-[11px] leading-snug text-[var(--text-secondary)]">{t(opt.descKey)}</span>
      </button>
    {/each}
  </div>
</div>
