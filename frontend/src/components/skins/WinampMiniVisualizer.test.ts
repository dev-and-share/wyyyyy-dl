import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/svelte';
import WinampMiniVisualizer from './WinampMiniVisualizer.svelte';

describe('WinampMiniVisualizer lifecycle & power gate', () => {
  let rafQueue: FrameRequestCallback[] = [];
  let rafSpy: ReturnType<typeof vi.spyOn>;
  let cafSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    rafQueue = [];
    rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      writable: true,
      configurable: true
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);

    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('hover: hover'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn()
    }));

    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: ''
    }) as any;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stops scheduling requestAnimationFrame once settled in paused state', () => {
    const { unmount } = render(WinampMiniVisualizer, {
      playing: false,
      barCount: 6
    });

    // 初次挂载在暂停状态下只同步画一次静止底座，不应继续排队 rAF 空转
    expect(rafSpy).not.toHaveBeenCalled();
    unmount();
  });

  it('runs rAF while playing, pauses on hidden/desktop blur, and resumes on restore', async () => {
    const { unmount } = render(WinampMiniVisualizer, {
      playing: true,
      barCount: 6
    });

    expect(rafSpy).toHaveBeenCalledTimes(1);

    // 桌面端失焦切去别的 App -> 取消帧调度
    window.dispatchEvent(new Event('blur'));
    expect(cafSpy).toHaveBeenCalled();

    // 重新聚焦 -> 恢复调度
    const beforeFocusCount = rafSpy.mock.calls.length;
    window.dispatchEvent(new Event('focus'));
    expect(rafSpy.mock.calls.length).toBeGreaterThan(beforeFocusCount);

    // 切后台 hidden -> 取消调度
    const beforeHiddenCafCount = cafSpy.mock.calls.length;
    Object.defineProperty(document, 'visibilityState', {
      value: 'hidden',
      writable: true,
      configurable: true
    });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(cafSpy.mock.calls.length).toBeGreaterThan(beforeHiddenCafCount);

    unmount();
  });
});
