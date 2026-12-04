import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import SettingsAnimationPolicyControl from './SettingsAnimationPolicyControl.svelte';
import { appAnimationState } from '../../lib/appAnimationState.svelte';
import { DESKTOP_ANIMATION_POLICY_STORAGE_KEY } from '../../lib/animationVisibility';
import { setLocale } from '../../lib/i18n/index.svelte';

describe('SettingsAnimationPolicyControl', () => {
  beforeEach(async () => {
    localStorage.clear();
    await setLocale('zh-CN');
    appAnimationState.setDesktopPolicy('pause_on_blur');
  });

  it('renders both animation policy options with pause_on_blur active by default', () => {
    const { getByTestId } = render(SettingsAnimationPolicyControl);

    expect(getByTestId('settings-animation-policy-card')).toBeInTheDocument();
    expect(getByTestId('btn-anim-policy-blur')).toHaveAttribute('aria-pressed', 'true');
    expect(getByTestId('btn-anim-policy-occluded')).toHaveAttribute('aria-pressed', 'false');
    expect(getByTestId('settings-animation-policy-hint')).toHaveTextContent('切到其他软件即停帧省 GPU');
  });

  it('switches to pause_when_occluded, persists to localStorage, and notifies showToast', async () => {
    const showToast = vi.fn();
    const { getByTestId } = render(SettingsAnimationPolicyControl, { showToast });

    await fireEvent.click(getByTestId('btn-anim-policy-occluded'));

    expect(appAnimationState.desktopPolicy).toBe('pause_when_occluded');
    expect(localStorage.getItem(DESKTOP_ANIMATION_POLICY_STORAGE_KEY)).toBe('pause_when_occluded');
    expect(getByTestId('btn-anim-policy-occluded')).toHaveAttribute('aria-pressed', 'true');
    expect(getByTestId('btn-anim-policy-blur')).toHaveAttribute('aria-pressed', 'false');
    expect(getByTestId('settings-animation-policy-hint')).toHaveTextContent('窗口只要还露出一部分就继续动画');
    expect(showToast).toHaveBeenCalledWith('后台动画策略已切换为：仅完全遮挡时暂停', 'success', 2200);

    // 重复点击同一选项不重复弹窗
    await fireEvent.click(getByTestId('btn-anim-policy-occluded'));
    expect(showToast).toHaveBeenCalledTimes(1);

    // 切换回失焦即暂停
    await fireEvent.click(getByTestId('btn-anim-policy-blur'));
    expect(appAnimationState.desktopPolicy).toBe('pause_on_blur');
    expect(localStorage.getItem(DESKTOP_ANIMATION_POLICY_STORAGE_KEY)).toBe('pause_on_blur');
    expect(showToast).toHaveBeenCalledWith('后台动画策略已切换为：失焦即暂停', 'success', 2200);
  });
});
