/**
 * 全局 CSS 动画活跃状态 (基于 animationVisibility 门控)
 * 当页面进入后台 (hidden)、系统启用减弱动态效果、或桌面端窗口失焦切到其他 App 时，
 * 自动将 active 置为 false（SP 移动端免疫 blur 失焦），使 CSS 旋转与流光动画一并暂停。
 */

import { createAnimationGate } from './animationVisibility';

class AppAnimationState {
  active = $state(true);
  immersiveOverlayOpen = $state(false);
  shellActive = $derived(this.active && !this.immersiveOverlayOpen);

  private gate = createAnimationGate({
    playing: true,
    notPlayingPolicy: 'run',
    pauseOnDesktopBlur: true,
    onModeChange: (mode) => {
      this.active = mode !== 'stop';
    }
  });

  constructor() {
    this.active = this.gate.shouldRun();
  }

  setImmersiveOverlayOpen(open: boolean) {
    this.immersiveOverlayOpen = open;
  }
}

export const appAnimationState = new AppAnimationState();
