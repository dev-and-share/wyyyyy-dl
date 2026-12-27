import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/svelte';
import SettingsDrawer from './SettingsDrawer.svelte';
import TopBar from './TopBar.svelte';

vi.mock('../lib/api', () => ({
  api: {
    loginStatus: vi.fn().mockResolvedValue({ code: '000000', data: true }),
    setCookie: vi.fn().mockResolvedValue({ code: '000000', data: 'ok' }),
    historyScan: vi.fn().mockResolvedValue({ code: '000000', data: {} }),
    historyScanExternal: vi.fn().mockResolvedValue({ code: '000000', data: {} }),
    historyImportUntracked: vi.fn().mockResolvedValue({ code: '000000', data: 5 }),
    historyCleanMissing: vi.fn().mockResolvedValue({ code: '000000', data: 3 }),
    getGeoProxyConfig: vi.fn().mockResolvedValue({ code: '000000', data: { enabled: false } }),
    saveGeoProxyConfig: vi.fn().mockResolvedValue({ code: '000000', data: {} }),
    testGeoProxy: vi.fn().mockResolvedValue({ code: '000000', data: {} }),
    refreshGeoProxyPool: vi.fn().mockResolvedValue({ code: '000000', data: {} })
  }
}));

vi.mock('../lib/browserCacheHelper', () => ({
  scanBrowserCache: vi.fn().mockResolvedValue({ list: [], totalBytes: 0 }),
  clearLowPlayCountCacheEntries: vi.fn().mockResolvedValue(0),
  clearAllBrowserAudioCache: vi.fn().mockResolvedValue(undefined)
}));

describe('TopBar & SettingsDrawer Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('TopBar renders settings button and triggers onOpenSettings', async () => {
    const onOpenSettings = vi.fn();
    const onToggleTheme = vi.fn();
    const onSwitchTab = vi.fn();

    render(TopBar, {
      tab: 'playlist',
      themeMode: 'dark',
      onSwitchTab,
      onToggleTheme,
      onOpenSettings
    });

    const btnSettings = screen.getByTestId('btn-open-settings');
    expect(btnSettings).toBeTruthy();
    await fireEvent.click(btnSettings);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('SettingsDrawer renders sections and toggles repeat', async () => {
    const onToggleRepeat = vi.fn();
    const onSelectTheme = vi.fn();
    const onOpenPeq = vi.fn();
    const onClose = vi.fn();

    render(SettingsDrawer, {
      repeat: false,
      themeMode: 'dark',
      onToggleRepeat,
      onSelectTheme,
      onOpenPeq,
      onClose
    });

    expect(screen.getByText('系统偏好设置')).toBeTruthy();
    expect(screen.getByText('允许重复下载')).toBeTruthy();

    const switchBtn = screen.getByTestId('switch-repeat');
    await fireEvent.click(switchBtn);
    expect(onToggleRepeat).toHaveBeenCalledTimes(1);

    const closeBtn = screen.getByTestId('btn-close-settings');
    await fireEvent.click(closeBtn);
    await new Promise((r) => setTimeout(r, 250));
    expect(onClose).toHaveBeenCalled();
  });

  it('SettingsDrawer allows selecting theme mode', async () => {
    const onToggleRepeat = vi.fn();
    const onSelectTheme = vi.fn();
    const onOpenPeq = vi.fn();
    const onClose = vi.fn();

    render(SettingsDrawer, {
      repeat: false,
      themeMode: 'dark',
      onToggleRepeat,
      onSelectTheme,
      onOpenPeq,
      onClose
    });

    const lightBtn = screen.getByText('浅色');
    await fireEvent.click(lightBtn);
    expect(onSelectTheme).toHaveBeenCalledWith('light');

    const autoBtn = screen.getByText('自动');
    await fireEvent.click(autoBtn);
    expect(onSelectTheme).toHaveBeenCalledWith('auto');
  });

  it('SettingsDrawer allows selecting player skins', async () => {
    const onToggleRepeat = vi.fn();
    const onSelectTheme = vi.fn();
    const onOpenPeq = vi.fn();
    const onClose = vi.fn();

    render(SettingsDrawer, {
      repeat: false,
      themeMode: 'dark',
      onToggleRepeat,
      onSelectTheme,
      onOpenPeq,
      onClose
    });

    expect(screen.getByText('播放器皮肤')).toBeTruthy();

    const auroraBtn = screen.getByTestId('settings-skin-aurora');
    await fireEvent.click(auroraBtn);
    expect(localStorage.getItem('player_skin')).toBe('aurora');

    const cassetteBtn = screen.getByTestId('settings-skin-cassette');
    await fireEvent.click(cassetteBtn);
    expect(localStorage.getItem('player_skin')).toBe('cassette');

    const winampBtn = screen.getByTestId('settings-skin-winamp');
    await fireEvent.click(winampBtn);
    expect(localStorage.getItem('player_skin')).toBe('winamp');

    const cyberBtn = screen.getByTestId('settings-skin-cyber');
    await fireEvent.click(cyberBtn);
    expect(localStorage.getItem('player_skin')).toBe('cyber');

    const tubeBtn = screen.getByTestId('settings-skin-tube');
    await fireEvent.click(tubeBtn);
    expect(localStorage.getItem('player_skin')).toBe('tube');
  });

  it('SettingsDrawer has top priority z-index and safe area padding to prevent player occlusion', () => {
    const { container } = render(SettingsDrawer, {
      repeat: false,
      themeMode: 'dark',
      onToggleRepeat: vi.fn(),
      onSelectTheme: vi.fn(),
      onOpenPeq: vi.fn(),
      onClose: vi.fn()
    });

    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('z-[100050]');
    expect(dialog.className).toContain('pb-[calc(16px+env(safe-area-inset-bottom,0px))]');

    // Backdrop should be z-[100049] and support skin gradient backdrop blur
    const backdrop = container.firstElementChild as HTMLElement;
    expect(backdrop.className).toContain('z-[100049]');
    expect(backdrop.className).toContain('backdrop-blur-md');
  });

  it('renders footer easter egg version badge and slogan', () => {
    render(SettingsDrawer, {
      repeat: false,
      themeMode: 'dark',
      onToggleRepeat: vi.fn(),
      onSelectTheme: vi.fn(),
      onOpenPeq: vi.fn(),
      onClose: vi.fn()
    });

    const easterEgg = screen.getByTestId('settings-version-easter-egg');
    expect(easterEgg).toBeTruthy();
    expect(easterEgg.textContent).toContain('Whatever You Yearn');
  });

  it('transforms top header version badge into clickable update button when new version is available', async () => {
    render(SettingsDrawer, {
      repeat: false,
      themeMode: 'dark',
      onToggleRepeat: vi.fn(),
      onSelectTheme: vi.fn(),
      onOpenPeq: vi.fn(),
      onClose: vi.fn()
    });

    expect(screen.getByTestId('settings-header-version')).toBeTruthy();
    expect(screen.queryByTestId('btn-settings-update-version')).toBeNull();

    window.dispatchEvent(new CustomEvent('wyy:pwa-update-available', { detail: { version: 'v5.5.99' } }));
    await new Promise((r) => setTimeout(r, 10));

    const updateBtn = screen.getByTestId('btn-settings-update-version');
    expect(updateBtn).toBeTruthy();
    expect(updateBtn.textContent).toContain('v5.5.99');
    expect(updateBtn.textContent).toContain('点击更新');
  });

  it('renders desktop animation policy control inside Appearance section and updates policy', async () => {
    const showToast = vi.fn();
    render(SettingsDrawer, {
      repeat: false,
      themeMode: 'dark',
      onToggleRepeat: vi.fn(),
      onSelectTheme: vi.fn(),
      onOpenPeq: vi.fn(),
      onClose: vi.fn(),
      showToast
    });

    const occludedBtn = screen.getByTestId('btn-anim-policy-occluded');
    expect(occludedBtn).toBeTruthy();
    await fireEvent.click(occludedBtn);
    expect(localStorage.getItem('wyy_desktop_animation_policy')).toBe('pause_when_occluded');
    expect(showToast).toHaveBeenCalled();
  });

  it('renders playback engine mode switcher inside Audio Experience and force offline switch inside Mobile Offline Cache', async () => {
    const { platform } = await import('../lib/platform');
    const prevSupportsCache = platform.supportsCache;
    // @ts-ignore
    platform.supportsCache = true;
    const showToast = vi.fn();
    try {
      render(SettingsDrawer, {
        repeat: false,
        themeMode: 'dark',
        onToggleRepeat: vi.fn(),
        onSelectTheme: vi.fn(),
        onOpenPeq: vi.fn(),
        onClose: vi.fn(),
        showToast
      });

      const modeV11Btn = screen.getByTestId('btn-engine-mode-native-cache-v11');
      expect(modeV11Btn).toBeTruthy();
      await fireEvent.click(modeV11Btn);
      expect(localStorage.getItem('wyy_playback_engine_mode')).toBe('native-cache-v11');

      const modeBtn = screen.getByTestId('btn-engine-mode-native-cache');
      expect(modeBtn).toBeTruthy();
      await fireEvent.click(modeBtn);
      expect(localStorage.getItem('wyy_playback_engine_mode')).toBe('native-cache');
      expect(showToast).toHaveBeenCalled();

      const forceOfflineBtn = screen.getByTestId('switch-force-offline');
      expect(forceOfflineBtn).toBeTruthy();
      await fireEvent.click(forceOfflineBtn);
      expect(localStorage.getItem('wyy_force_offline_mode')).toBe('true');
    } finally {
      // @ts-ignore
      platform.supportsCache = prevSupportsCache;
      localStorage.removeItem('wyy_playback_engine_mode');
      localStorage.removeItem('wyy_force_offline_mode');
    }
  });
});
