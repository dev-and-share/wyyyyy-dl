/**
 * 统一动画可见性与节能门控系统 (Animation Visibility & Power Gate)
 *
 * 目标：
 * 1. 页面不可见 (visibilityState === 'hidden') 或元素离开视口/被隐藏时，全平台立刻停止 rAF。
 * 2. 系统开启减弱动态效果 (prefers-reduced-motion: reduce) 时，全平台停止动画。
 * 3. 桌面端多窗口切到其他 App (window.blur / !document.hasFocus()) 时停止高耗能动画；
 *    ⚠️ 严格隔离 SP (iOS / 触摸移动设备)：SP 上拉下控制中心/弹出键盘会触发 blur，
 *       且切 App 本身会触发 visibilitychange: hidden，因此 SP 绝不启用 blur 停帧。
 * 4. 支持暂停态策略：立即停帧 ('stop')、低帧率待机 ('throttle') 或平稳归零后停帧 (isIdleSettled)。
 */

import { platform } from './platform';

export type AnimationRunMode = 'run' | 'throttle' | 'stop';
export type NotPlayingPolicy = 'run' | 'throttle' | 'stop';
export type DesktopAnimationPolicy = 'pause_on_blur' | 'pause_when_occluded';

export const DESKTOP_ANIMATION_POLICY_STORAGE_KEY = 'wyy_desktop_animation_policy';

const desktopPolicyListeners = new Set<(policy: DesktopAnimationPolicy) => void>();
let fallbackDesktopPolicy: DesktopAnimationPolicy = 'pause_on_blur';

export function normalizeDesktopAnimationPolicy(raw: unknown): DesktopAnimationPolicy {
  return raw === 'pause_when_occluded' ? 'pause_when_occluded' : 'pause_on_blur';
}

/**
 * 读取桌面端失焦/遮挡动画节能策略，默认为 'pause_on_blur'。
 */
export function getDesktopAnimationPolicy(): DesktopAnimationPolicy {
  if (typeof localStorage !== 'undefined') {
    try {
      const stored = localStorage.getItem(DESKTOP_ANIMATION_POLICY_STORAGE_KEY);
      if (stored !== null) {
        return normalizeDesktopAnimationPolicy(stored);
      }
      return 'pause_on_blur';
    } catch {
      return fallbackDesktopPolicy;
    }
  }
  return fallbackDesktopPolicy;
}

/**
 * 设置并持久化桌面端失焦/遮挡动画策略，并同步通知所有已挂载的门控器。
 */
export function setDesktopAnimationPolicy(policy: DesktopAnimationPolicy): void {
  const normalized = normalizeDesktopAnimationPolicy(policy);
  fallbackDesktopPolicy = normalized;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(DESKTOP_ANIMATION_POLICY_STORAGE_KEY, normalized);
    } catch {
      // 忽略隐身模式/存储受限场景
    }
  }
  for (const listener of desktopPolicyListeners) {
    listener(normalized);
  }
}

export function subscribeDesktopAnimationPolicy(
  listener: (policy: DesktopAnimationPolicy) => void
): () => void {
  desktopPolicyListeners.add(listener);
  return () => {
    desktopPolicyListeners.delete(listener);
  };
}

export interface DesktopEnvSnapshot {
  isIOS: boolean;
  /** null 表示运行环境不支持 (hover: hover) and (pointer: fine) 媒体查询 */
  hasFineHoverPointer: boolean | null;
  maxTouchPoints: number;
  innerWidth: number;
}

export interface AnimationGateSnapshot {
  prefersReducedMotion: boolean;
  isPageVisible: boolean;
  isElementVisible: boolean;
  isWindowFocused: boolean;
  desktopBlurGuardEnabled: boolean;
  pauseOnDesktopBlur: boolean;
  isPlaying: boolean;
  notPlayingPolicy: NotPlayingPolicy;
  isIdleSettled: boolean;
}

export interface AnimationGateOptions {
  playing?: boolean;
  notPlayingPolicy?: NotPlayingPolicy;
  pauseOnDesktopBlur?: boolean;
  /** 'run' 模式下最高帧率上限 (不传或 <=0 表示不限帧，跟随显示器刷新率) */
  maxFps?: number;
  throttleFps?: number;
  element?: HTMLElement | null;
  isIOS?: boolean;
  onModeChange?: (mode: AnimationRunMode) => void;
}

export interface AnimationGate {
  getMode(): AnimationRunMode;
  shouldRun(): boolean;
  shouldDrawFrame(nowMs?: number): boolean;
  setPlaying(playing: boolean): void;
  setIdleSettled(settled: boolean): void;
  setElement(element: HTMLElement | null): void;
  getSnapshot(): AnimationGateSnapshot;
  destroy(): void;
}

const FINE_POINTER_QUERY = '(hover: hover) and (pointer: fine)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/**
 * 纯函数：判断当前运行环境是否应启用桌面端失焦停帧保护。
 * SP（iOS / Android 手机 / 平板粗指针设备）始终返回 false。
 */
export function shouldEnableDesktopBlurGuard(env: DesktopEnvSnapshot): boolean {
  if (env.isIOS) return false;
  if (env.hasFineHoverPointer !== null) {
    return env.hasFineHoverPointer;
  }
  return env.maxTouchPoints === 0 && env.innerWidth >= 1024;
}

/**
 * 纯函数：根据完整环境与播放快照计算当前动画运行模式。
 */
export function evaluateAnimationMode(snapshot: AnimationGateSnapshot): AnimationRunMode {
  if (snapshot.prefersReducedMotion) return 'stop';
  if (!snapshot.isPageVisible) return 'stop';
  if (!snapshot.isElementVisible) return 'stop';
  if (snapshot.desktopBlurGuardEnabled && snapshot.pauseOnDesktopBlur && !snapshot.isWindowFocused) {
    return 'stop';
  }
  if (!snapshot.isPlaying) {
    if (snapshot.isIdleSettled || snapshot.notPlayingPolicy === 'stop') {
      return 'stop';
    }
    if (snapshot.notPlayingPolicy === 'throttle') {
      return 'throttle';
    }
  }
  return 'run';
}

function safeMatchMedia(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return null;
  }
  try {
    return window.matchMedia(query);
  } catch {
    return null;
  }
}

export function readDesktopEnvSnapshot(isIOSOverride?: boolean): DesktopEnvSnapshot {
  const isIOS = isIOSOverride ?? platform.isIOS;
  const fineMql = safeMatchMedia(FINE_POINTER_QUERY);
  let hasFineHoverPointer: boolean | null = false;
  if (fineMql) {
    hasFineHoverPointer = fineMql.media !== 'not all' ? Boolean(fineMql.matches) : null;
  }
  const maxTouchPoints =
    typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number'
      ? navigator.maxTouchPoints
      : 0;
  const innerWidth = typeof window !== 'undefined' ? window.innerWidth : 0;

  return {
    isIOS,
    hasFineHoverPointer,
    maxTouchPoints,
    innerWidth
  };
}

function readIsPageVisible(): boolean {
  if (typeof document === 'undefined') return true;
  return document.visibilityState !== 'hidden';
}

function readIsWindowFocused(): boolean {
  if (typeof document === 'undefined' || typeof document.hasFocus !== 'function') {
    return true;
  }
  return document.hasFocus();
}

function addMediaListener(mql: MediaQueryList | null, handler: () => void): () => void {
  if (!mql) return () => {};
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }
  if (typeof mql.addListener === 'function') {
    mql.addListener(handler);
    return () => mql.removeListener(handler);
  }
  return () => {};
}

/**
 * 创建动画运行门控器，自动监听页面可见性、桌面窗口焦点、媒体查询与元素视口可见性。
 */
export function createAnimationGate(options: AnimationGateOptions = {}): AnimationGate {
  const notPlayingPolicy: NotPlayingPolicy = options.notPlayingPolicy ?? 'run';
  const hasExplicitPauseOnBlur = typeof options.pauseOnDesktopBlur === 'boolean';
  let pauseOnDesktopBlur = hasExplicitPauseOnBlur
    ? Boolean(options.pauseOnDesktopBlur)
    : getDesktopAnimationPolicy() === 'pause_on_blur';
  const runIntervalMs = options.maxFps && options.maxFps > 0 ? 1000 / options.maxFps : 0;
  const throttleIntervalMs = 1000 / Math.max(1, options.throttleFps ?? 20);
  const isIOSOverride = options.isIOS;

  let isPlaying = options.playing ?? true;
  let isIdleSettled = false;
  let isPageVisible = readIsPageVisible();
  let isWindowFocused = readIsWindowFocused();
  let isInViewport = true;
  let hasNonZeroSize = true;
  let desktopBlurGuardEnabled = shouldEnableDesktopBlurGuard(readDesktopEnvSnapshot(isIOSOverride));

  const reducedMotionMql = safeMatchMedia(REDUCED_MOTION_QUERY);
  const finePointerMql = safeMatchMedia(FINE_POINTER_QUERY);
  let prefersReducedMotion = Boolean(reducedMotionMql?.matches);

  let lastDrawMs = -Infinity;
  let observedEl: HTMLElement | null = null;
  let intersectionObserver: IntersectionObserver | null = null;
  let resizeObserver: ResizeObserver | null = null;

  const buildSnapshot = (): AnimationGateSnapshot => ({
    prefersReducedMotion,
    isPageVisible,
    isElementVisible: isInViewport && hasNonZeroSize,
    isWindowFocused,
    desktopBlurGuardEnabled,
    pauseOnDesktopBlur,
    isPlaying,
    notPlayingPolicy,
    isIdleSettled
  });

  let currentMode: AnimationRunMode = evaluateAnimationMode(buildSnapshot());

  const notifyIfChanged = () => {
    const nextMode = evaluateAnimationMode(buildSnapshot());
    if (nextMode !== currentMode) {
      const prevMode = currentMode;
      currentMode = nextMode;
      if (prevMode === 'stop' && nextMode !== 'stop') {
        lastDrawMs = -Infinity;
      }
      options.onModeChange?.(nextMode);
    }
  };

  const cleanupElementObservers = () => {
    intersectionObserver?.disconnect();
    intersectionObserver = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
  };

  const syncElementVisibility = (el: HTMLElement | null) => {
    cleanupElementObservers();
    observedEl = el;
    if (!el) {
      isInViewport = true;
      hasNonZeroSize = true;
      notifyIfChanged();
      return;
    }

    if (typeof IntersectionObserver === 'function') {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[entries.length - 1];
          if (!entry) return;
          isInViewport = entry.isIntersecting;
          notifyIfChanged();
        },
        { threshold: 0 }
      );
      intersectionObserver.observe(el);
    }

    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const { width, height } = entry.contentRect;
        hasNonZeroSize = width > 0 && height > 0;
        notifyIfChanged();
      });
      resizeObserver.observe(el);
    }
  };

  const onVisibilityChange = () => {
    isPageVisible = readIsPageVisible();
    notifyIfChanged();
  };

  const onWindowFocus = () => {
    isWindowFocused = true;
    notifyIfChanged();
  };

  const onWindowBlur = () => {
    isWindowFocused = false;
    notifyIfChanged();
  };

  const onReducedMotionChange = () => {
    prefersReducedMotion = Boolean(reducedMotionMql?.matches);
    notifyIfChanged();
  };

  const onPointerEnvChange = () => {
    desktopBlurGuardEnabled = shouldEnableDesktopBlurGuard(readDesktopEnvSnapshot(isIOSOverride));
    notifyIfChanged();
  };

  const applyPolicy = (policy: DesktopAnimationPolicy) => {
    if (hasExplicitPauseOnBlur) return;
    const nextPauseOnBlur = policy === 'pause_on_blur';
    if (nextPauseOnBlur !== pauseOnDesktopBlur) {
      pauseOnDesktopBlur = nextPauseOnBlur;
      notifyIfChanged();
    }
  };

  const onStorageChange = (e: StorageEvent) => {
    if (e.key === DESKTOP_ANIMATION_POLICY_STORAGE_KEY) {
      applyPolicy(normalizeDesktopAnimationPolicy(e.newValue));
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('resize', onPointerEnvChange);
    if (!hasExplicitPauseOnBlur) {
      window.addEventListener('storage', onStorageChange);
    }
  }
  const removePolicySubscription = hasExplicitPauseOnBlur
    ? () => {}
    : subscribeDesktopAnimationPolicy(applyPolicy);
  const removeReducedMotion = addMediaListener(reducedMotionMql, onReducedMotionChange);
  const removeFinePointer = addMediaListener(finePointerMql, onPointerEnvChange);

  if (options.element) {
    syncElementVisibility(options.element);
  }

  return {
    getMode: () => currentMode,
    shouldRun: () => currentMode !== 'stop',
    shouldDrawFrame: (nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()) => {
      if (currentMode === 'stop') return false;
      const minIntervalMs = currentMode === 'throttle' ? throttleIntervalMs : runIntervalMs;
      if (minIntervalMs <= 0 || nowMs - lastDrawMs >= minIntervalMs) {
        lastDrawMs = nowMs;
        return true;
      }
      return false;
    },
    setPlaying: (playing: boolean) => {
      isPlaying = playing;
      if (playing) {
        isIdleSettled = false;
      }
      notifyIfChanged();
    },
    setIdleSettled: (settled: boolean) => {
      const next = isPlaying ? false : settled;
      if (next !== isIdleSettled) {
        isIdleSettled = next;
        notifyIfChanged();
      }
    },
    setElement: (element: HTMLElement | null) => {
      if (element !== observedEl) {
        syncElementVisibility(element);
      }
    },
    getSnapshot: buildSnapshot,
    destroy: () => {
      cleanupElementObservers();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onWindowFocus);
        window.removeEventListener('blur', onWindowBlur);
        window.removeEventListener('resize', onPointerEnvChange);
        if (!hasExplicitPauseOnBlur) {
          window.removeEventListener('storage', onStorageChange);
        }
      }
      removePolicySubscription();
      removeReducedMotion();
      removeFinePointer();
    }
  };
}
