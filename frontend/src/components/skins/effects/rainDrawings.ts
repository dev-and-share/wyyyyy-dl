// 玻璃上的真实水滴模型 (带重力张力、停顿流淌与滞留微痕)
export interface GlassDrop {
  x: number;
  y: number;
  radius: number;
  targetRadius: number;
  mass: number;
  threshold: number;
  vy: number;
  isSliding: boolean;
  slidePauseTimer: number; // 停顿流淌节奏感 (Staccato Trickling)
  tail: { x: number; y: number; r: number; alpha: number }[];
}

// 窗外远处倾斜飞速下落的密集雨丝 (远景景深雨)
export interface RainStreak {
  x: number;
  y: number;
  len: number;
  speed: number;
  thickness: number;
  alpha: number;
}

// 玻璃表面的静态微小水汽凝露 (窗户温差雾气微露)
export interface MicroDew {
  x: number;
  y: number;
  r: number;
  alpha: number;
}

// 雨点撞击玻璃瞬间激起的飞溅水花与飞溅微珠
export interface SplashRing {
  x: number;
  y: number;
  r: number;
  maxR: number;
  alpha: number;
  particles: { x: number; y: number; vx: number; vy: number; alpha: number }[];
}

// 远景雨雾夜景梦幻散景光斑 (径向羽化衰减)
export interface BokehLight {
  x: number;
  y: number;
  radius: number;
  r: number;
  g: number;
  b: number;
  maxAlpha: number;
  pulseOffset: number;
}

/**
 * 绘制高保真真实玻璃水滴 (椭圆重力接触角、透镜聚光折射与锋芒高光)
 */
export function drawRealisticDrop(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  alpha = 1,
  isSliding = false,
  isLight = false
): void {
  if (r <= 0.6) return;
  ctx.save();

  const stretchY = isSliding ? 1.12 : 1.04;
  const squeezeX = isSliding ? 0.92 : 0.96;

  // (a) 下垂接触角微阴影 (真实水珠趴在玻璃上的重力下垂微阴影)
  // In light mode, keep the contact shadow faint and cool-tinted so the droplet stays clear rather than murky grey.
  ctx.beginPath();
  ctx.ellipse(x + r * 0.08, y + r * 0.16, r * 0.95 * squeezeX, r * 1.05 * stretchY, 0, 0, Math.PI * 2);
  ctx.fillStyle = isLight
    ? `rgba(30, 64, 175, ${0.07 * alpha})`
    : `rgba(0, 10, 25, ${0.45 * alpha})`;
  ctx.fill();

  // (b) 水滴本体透镜 (微蓝透亮质感)
  ctx.beginPath();
  ctx.ellipse(x, y, r * squeezeX, r * stretchY, 0, 0, Math.PI * 2);
  if (isLight && typeof ctx.createLinearGradient === 'function') {
    const bodyGrad = ctx.createLinearGradient(x - r, y - r, x + r, y + r);
    bodyGrad.addColorStop(0, `rgba(125, 211, 252, ${0.18 * alpha})`);
    bodyGrad.addColorStop(0.5, `rgba(224, 242, 254, ${0.08 * alpha})`);
    bodyGrad.addColorStop(1, `rgba(255, 255, 255, ${0.45 * alpha})`);
    ctx.fillStyle = bodyGrad;
  } else {
    ctx.fillStyle = isLight
      ? `rgba(186, 230, 253, ${0.18 * alpha})`
      : `rgba(186, 230, 253, ${0.25 * alpha})`;
  }
  ctx.fill();

  // (c) 边缘表面张力弯月暗圈 (Dark Meniscus Rim)
  ctx.lineWidth = Math.max(0.6, r * (isLight ? 0.12 : 0.14));
  if (isLight && typeof ctx.createLinearGradient === 'function') {
    const rimGrad = ctx.createLinearGradient(x - r, y - r, x + r, y + r);
    rimGrad.addColorStop(0, `rgba(147, 197, 253, ${0.32 * alpha})`);
    rimGrad.addColorStop(0.55, `rgba(56, 189, 248, ${0.30 * alpha})`);
    rimGrad.addColorStop(1, `rgba(37, 99, 235, ${0.36 * alpha})`);
    ctx.strokeStyle = rimGrad;
  } else {
    ctx.strokeStyle = isLight
      ? `rgba(59, 130, 246, ${0.32 * alpha})`
      : `rgba(12, 30, 54, ${0.65 * alpha})`;
  }
  ctx.stroke();

  // (d) 底部透镜聚光反光弧 (Bottom Caustic Glow)
  ctx.beginPath();
  ctx.arc(x, y + r * (isSliding ? 0.38 : 0.32), r * 0.65, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.strokeStyle = isLight
    ? `rgba(255, 255, 255, ${0.85 * alpha})`
    : `rgba(224, 242, 254, ${0.65 * alpha})`;
  ctx.lineWidth = Math.max(0.7, r * 0.22);
  ctx.stroke();

  // (e) 顶部真实锐利星芒高光点 (Pinpoint Specular Highlight)
  ctx.beginPath();
  ctx.arc(x - r * 0.30, y - r * 0.32, Math.max(0.7, r * 0.26), 0, Math.PI * 2);
  ctx.fillStyle = `rgba(255, 255, 255, ${0.98 * alpha})`;
  ctx.fill();

  // (f) 极小次高光微点
  if (r > 3.5) {
    ctx.beginPath();
    ctx.arc(x + r * 0.25, y + r * 0.28, r * 0.14, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 255, 255, ${0.6 * alpha})`;
    ctx.fill();
  }

  ctx.restore();
}
