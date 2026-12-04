import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  shouldEnableDesktopBlurGuard,
  evaluateAnimationMode,
  createAnimationGate,
  getDesktopAnimationPolicy,
  setDesktopAnimationPolicy,
  DESKTOP_ANIMATION_POLICY_STORAGE_KEY,
  type AnimationGateSnapshot
} from './animationVisibility';

function baseSnapshot(overrides: Partial<AnimationGateSnapshot> = {}): AnimationGateSnapshot {
  return {
    prefersReducedMotion: false,
    isPageVisible: true,
    isElementVisible: true,
    isWindowFocused: true,
    desktopBlurGuardEnabled: true,
    pauseOnDesktopBlur: true,
    isPlaying: true,
    notPlayingPolicy: 'run',
    isIdleSettled: false,
    ...overrides
  };
}

describe('animationVisibility pure rules', () => {
  it('disables desktop blur guard on iOS / SP and coarse-pointer devices', () => {
    // iOS 即使满足宽屏或 fine pointer 也不启用 blur 停帧
    expect(
      shouldEnableDesktopBlurGuard({
        isIOS: true,
        hasFineHoverPointer: true,
        maxTouchPoints: 5,
        innerWidth: 1280
      })
    ).toBe(false);

    // 手机 / 平板粗指针设备
    expect(
      shouldEnableDesktopBlurGuard({
        isIOS: false,
        hasFineHoverPointer: false,
        maxTouchPoints: 5,
        innerWidth: 1024
      })
    ).toBe(false);

    // 桌面端哪怕窗口被拉窄，依然是细指针 hover 设备
    expect(
      shouldEnableDesktopBlurGuard({
        isIOS: false,
        hasFineHoverPointer: true,
        maxTouchPoints: 0,
        innerWidth: 420
      })
    ).toBe(true);

    // 不支持媒体查询时的兜底分支
    expect(
      shouldEnableDesktopBlurGuard({
        isIOS: false,
        hasFineHoverPointer: null,
        maxTouchPoints: 0,
        innerWidth: 1280
      })
    ).toBe(true);
    expect(
      shouldEnableDesktopBlurGuard({
        isIOS: false,
        hasFineHoverPointer: null,
        maxTouchPoints: 2,
        innerWidth: 1280
      })
    ).toBe(false);
  });

  it('stops on reduced motion, hidden page, or invisible element', () => {
    expect(evaluateAnimationMode(baseSnapshot({ prefersReducedMotion: true }))).toBe('stop');
    expect(evaluateAnimationMode(baseSnapshot({ isPageVisible: false }))).toBe('stop');
    expect(evaluateAnimationMode(baseSnapshot({ isElementVisible: false }))).toBe('stop');
  });

  it('stops on window blur only on desktop, keeping SP animations alive on blur', () => {
    // 桌面端切到其他 App 失焦 -> 停止
    expect(
      evaluateAnimationMode(
        baseSnapshot({
          desktopBlurGuardEnabled: true,
          isWindowFocused: false
        })
      )
    ).toBe('stop');

    // SP 拉下控制中心 / 弹出输入法导致 blur -> 不误停
    expect(
      evaluateAnimationMode(
        baseSnapshot({
          desktopBlurGuardEnabled: false,
          isWindowFocused: false,
          isPageVisible: true,
          isPlaying: true
        })
      )
    ).toBe('run');
  });

  it('applies notPlayingPolicy and isIdleSettled correctly when paused', () => {
    expect(
      evaluateAnimationMode(baseSnapshot({ isPlaying: false, notPlayingPolicy: 'stop' }))
    ).toBe('stop');
    expect(
      evaluateAnimationMode(baseSnapshot({ isPlaying: false, notPlayingPolicy: 'throttle' }))
    ).toBe('throttle');
    expect(
      evaluateAnimationMode(
        baseSnapshot({ isPlaying: false, notPlayingPolicy: 'run', isIdleSettled: false })
      )
    ).toBe('run');
    expect(
      evaluateAnimationMode(
        baseSnapshot({ isPlaying: false, notPlayingPolicy: 'run', isIdleSettled: true })
      )
    ).toBe('stop');
  });
});

describe('createAnimationGate lifecycle & throttling', () => {
  let finePointerMatches = true;
  let reducedMotionMatches = false;

  beforeEach(() => {
    localStorage.clear();
    setDesktopAnimationPolicy('pause_on_blur');
    finePointerMatches = true;
    reducedMotionMatches = false;

    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      writable: true,
      configurable: true
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);

    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('hover: hover') ? finePointerMatches : reducedMotionMatches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn()
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as any).IntersectionObserver;
  });

  it('stops on desktop window blur and resumes on focus', () => {
    const onModeChange = vi.fn();
    const gate = createAnimationGate({
      playing: true,
      isIOS: false,
      onModeChange
    });

    expect(gate.getMode()).toBe('run');

    window.dispatchEvent(new Event('blur'));
    expect(gate.getMode()).toBe('stop');
    expect(gate.shouldRun()).toBe(false);
    expect(onModeChange).toHaveBeenLastCalledWith('stop');

    window.dispatchEvent(new Event('focus'));
    expect(gate.getMode()).toBe('run');
    expect(gate.shouldRun()).toBe(true);
    expect(onModeChange).toHaveBeenLastCalledWith('run');

    gate.destroy();
  });

  it('ignores window blur on SP (iOS / touch) and only pauses on visibilitychange hidden', () => {
    finePointerMatches = false;
    const onModeChange = vi.fn();
    const gate = createAnimationGate({
      playing: true,
      isIOS: true,
      onModeChange
    });

    expect(gate.getMode()).toBe('run');

    // SP 上 blur 不应停帧
    window.dispatchEvent(new Event('blur'));
    expect(gate.getMode()).toBe('run');
    expect(onModeChange).not.toHaveBeenCalled();

    // SP 切后台触发 visibilitychange hidden -> 立即停帧
    Object.defineProperty(document, 'visibilityState', {
      value: 'hidden',
      writable: true,
      configurable: true
    });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(gate.getMode()).toBe('stop');
    expect(onModeChange).toHaveBeenLastCalledWith('stop');

    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      writable: true,
      configurable: true
    });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(gate.getMode()).toBe('run');
    expect(onModeChange).toHaveBeenLastCalledWith('run');

    gate.destroy();
  });

  it('throttles frame drawing in throttle mode and stops when idle settled', () => {
    const onModeChange = vi.fn();
    const gate = createAnimationGate({
      playing: false,
      notPlayingPolicy: 'throttle',
      throttleFps: 20, // 50ms per frame
      isIOS: false,
      onModeChange
    });

    expect(gate.getMode()).toBe('throttle');
    expect(gate.shouldDrawFrame(1000)).toBe(true);
    expect(gate.shouldDrawFrame(1020)).toBe(false);
    expect(gate.shouldDrawFrame(1049)).toBe(false);
    expect(gate.shouldDrawFrame(1050)).toBe(true);

    // 归零静默后停止
    gate.setIdleSettled(true);
    expect(gate.getMode()).toBe('stop');
    expect(gate.shouldDrawFrame(2000)).toBe(false);
    expect(onModeChange).toHaveBeenLastCalledWith('stop');

    // 重新播放自动唤醒
    gate.setPlaying(true);
    expect(gate.getMode()).toBe('run');
    expect(gate.shouldDrawFrame(2010)).toBe(true);

    gate.destroy();
  });

  it('caps frame rate in run mode when maxFps is configured', () => {
    const gate = createAnimationGate({
      playing: true,
      maxFps: 45, // ~22.22ms per frame
      isIOS: false
    });

    expect(gate.getMode()).toBe('run');
    expect(gate.shouldDrawFrame(1000)).toBe(true);
    expect(gate.shouldDrawFrame(1010)).toBe(false);
    expect(gate.shouldDrawFrame(1022)).toBe(false);
    expect(gate.shouldDrawFrame(1023)).toBe(true);

    gate.destroy();
  });

  it('tracks element visibility via IntersectionObserver', () => {
    let observerCb: ((entries: Partial<IntersectionObserverEntry>[]) => void) | undefined;
    const disconnectSpy = vi.fn();
    (globalThis as any).IntersectionObserver = vi.fn().mockImplementation(function (
      cb: (entries: Partial<IntersectionObserverEntry>[]) => void
    ) {
      observerCb = cb;
      return {
        observe: vi.fn(),
        disconnect: disconnectSpy,
        unobserve: vi.fn()
      };
    });

    const el = document.createElement('canvas');
    const onModeChange = vi.fn();
    const gate = createAnimationGate({
      playing: true,
      isIOS: false,
      element: el,
      onModeChange
    });

    expect(gate.getMode()).toBe('run');
    expect(observerCb).toBeDefined();

    observerCb!([{ isIntersecting: false }]);
    expect(gate.getMode()).toBe('stop');
    expect(onModeChange).toHaveBeenLastCalledWith('stop');

    observerCb!([{ isIntersecting: true }]);
    expect(gate.getMode()).toBe('run');
    expect(onModeChange).toHaveBeenLastCalledWith('run');

    gate.destroy();
    expect(disconnectSpy).toHaveBeenCalled();
  });

  it('switches live gates between pause_on_blur and pause_when_occluded dynamically', () => {
    const onModeChange = vi.fn();
    const gate = createAnimationGate({
      playing: true,
      isIOS: false,
      onModeChange
    });

    expect(getDesktopAnimationPolicy()).toBe('pause_on_blur');
    window.dispatchEvent(new Event('blur'));
    expect(gate.getMode()).toBe('stop');

    // 切换为“仅完全遮挡时暂停”：哪怕仍处于失焦状态，窗口部分可见时也立刻恢复运行
    setDesktopAnimationPolicy('pause_when_occluded');
    expect(getDesktopAnimationPolicy()).toBe('pause_when_occluded');
    expect(localStorage.getItem(DESKTOP_ANIMATION_POLICY_STORAGE_KEY)).toBe('pause_when_occluded');
    expect(gate.getMode()).toBe('run');
    expect(onModeChange).toHaveBeenLastCalledWith('run');

    // 即便选择仅遮挡暂停，窗口被完全遮挡/切走(visibilityState=hidden)时依然会停帧
    Object.defineProperty(document, 'visibilityState', {
      value: 'hidden',
      writable: true,
      configurable: true
    });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(gate.getMode()).toBe('stop');

    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      writable: true,
      configurable: true
    });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(gate.getMode()).toBe('run');

    // 切回“失焦即暂停”且窗口仍失焦时，立即暂停
    setDesktopAnimationPolicy('pause_on_blur');
    expect(gate.getMode()).toBe('stop');

    gate.destroy();
  });

  it('respects explicit pauseOnDesktopBlur override over global policy', () => {
    setDesktopAnimationPolicy('pause_when_occluded');
    const explicitBlurGate = createAnimationGate({
      playing: true,
      isIOS: false,
      pauseOnDesktopBlur: true
    });

    window.dispatchEvent(new Event('blur'));
    expect(explicitBlurGate.getMode()).toBe('stop');

    explicitBlurGate.destroy();
  });
});
