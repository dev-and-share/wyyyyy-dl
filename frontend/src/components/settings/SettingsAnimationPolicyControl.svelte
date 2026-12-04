<script lang="ts">
  import type { DesktopAnimationPolicy } from '../../lib/animationVisibility';
  import { appAnimationState } from '../../lib/appAnimationState.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { Eye } from '@lucide/svelte';

  let {
    showToast = () => {}
  } = $props<{
    showToast?: (msg: string, type?: 'info' | 'success' | 'warning' | 'error', dur?: number) => void;
  }>();

  const options = $derived<{ val: DesktopAnimationPolicy; testId: string; label: string }[]>([
    {
      val: 'pause_on_blur',
      testId: 'btn-anim-policy-blur',
      label: t('settings.desktopAnimPolicyBlur')
    },
    {
      val: 'pause_when_occluded',
      testId: 'btn-anim-policy-occluded',
      label: t('settings.desktopAnimPolicyOccluded')
    }
  ]);

  function selectPolicy(val: DesktopAnimationPolicy, label: string) {
    if (appAnimationState.desktopPolicy === val) return;
    appAnimationState.setDesktopPolicy(val);
    showToast(t('settings.desktopAnimPolicyToast', { mode: label }), 'success', 2200);
  }
</script>

<div
  data-testid="settings-animation-policy-card"
  class="mt-1 p-3.5 rounded-2xl bg-[var(--nav-tabs-bg)] border border-[var(--border-color)] flex flex-col gap-2.5"
>
  <div class="flex flex-col gap-0.5 min-w-0">
    <div class="flex items-center gap-1.5">
      <Eye size={14} class="text-[var(--primary-color)] shrink-0" />
      <span class="font-semibold text-sm text-[var(--text-main)]">
        {t('settings.desktopAnimationPolicyTitle')}
      </span>
    </div>
    <span class="text-xs text-[var(--text-secondary)] leading-relaxed">
      {t('settings.desktopAnimationPolicyDesc')}
    </span>
  </div>

  <div class="p-1 rounded-xl bg-[var(--card-bg-solid,var(--card-bg))]/40 border border-[var(--border-color)]/60 grid grid-cols-2 gap-1">
    {#each options as opt (opt.val)}
      {@const active = appAnimationState.desktopPolicy === opt.val}
      <button
        type="button"
        data-testid={opt.testId}
        aria-pressed={active}
        class="py-2 px-2 rounded-lg text-xs font-medium cursor-pointer border-none transition-all flex items-center justify-center text-center leading-tight {active ? 'bg-[var(--card-bg)] text-[var(--text-main)] shadow-sm font-bold' : 'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-main)]'}"
        onclick={() => selectPolicy(opt.val, opt.label)}
      >
        <span class="break-words">{opt.label}</span>
      </button>
    {/each}
  </div>

  <p
    data-testid="settings-animation-policy-hint"
    class="text-[11px] text-[var(--text-muted)] leading-relaxed m-0 px-0.5"
  >
    {appAnimationState.desktopPolicy === 'pause_when_occluded'
      ? t('settings.desktopAnimPolicyOccludedHint')
      : t('settings.desktopAnimPolicyBlurHint')}
  </p>
</div>
