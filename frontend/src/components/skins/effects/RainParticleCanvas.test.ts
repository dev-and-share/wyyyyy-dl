import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/svelte';
import RainParticleCanvas from './RainParticleCanvas.svelte';
import { drawRealisticDrop } from './rainDrawings';

describe('RainParticleCanvas lifecycle & rendering', () => {
  let rafSpy: ReturnType<typeof vi.spyOn>;
  let cafSpy: ReturnType<typeof vi.spyOn>;

  let rafCallbacks: FrameRequestCallback[];
  let fillStyles: any[];
  let strokeStyles: any[];

  beforeEach(() => {
    rafCallbacks = [];
    fillStyles = [];
    strokeStyles = [];
    document.documentElement.removeAttribute('data-theme');

    rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length as any;
    });
    cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    window.matchMedia = vi.fn().mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn()
    }));

    const ctxMock: Record<string, any> = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      fill: vi.fn(() => {
        fillStyles.push(ctxMock.fillStyle);
      }),
      stroke: vi.fn(() => {
        strokeStyles.push(ctxMock.strokeStyle);
      }),
      arc: vi.fn(),
      ellipse: vi.fn(),
      createLinearGradient: vi.fn().mockImplementation(() => {
        const stops: Array<{ offset: number; color: string }> = [];
        return {
          stops,
          addColorStop: vi.fn((offset: number, color: string) => {
            stops.push({ offset, color });
          })
        };
      })
    };

    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue(ctxMock) as any;
  });

  afterEach(() => {
    document.documentElement.removeAttribute('data-theme');
    vi.restoreAllMocks();
  });

  it('mounts canvas element and starts animation loop', () => {
    const { getByTestId, unmount } = render(RainParticleCanvas, {
      playing: true
    });

    const canvas = getByTestId('rain-particle-canvas');
    expect(canvas).toBeDefined();
    expect(rafSpy).toHaveBeenCalled();

    unmount();
    expect(cafSpy).toHaveBeenCalled();
  });

  it('pauses loop on visibilitychange hidden and resumes on visible', () => {
    render(RainParticleCanvas, {
      playing: false
    });

    Object.defineProperty(document, 'visibilityState', {
      value: 'hidden',
      writable: true,
      configurable: true
    });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(cafSpy).toHaveBeenCalled();

    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      writable: true,
      configurable: true
    });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(rafSpy).toHaveBeenCalled();
  });

  it('uses translucent sky-blue palette in light mode instead of opaque dark shadow', () => {
    const ctx = HTMLCanvasElement.prototype.getContext('2d') as unknown as CanvasRenderingContext2D;
    drawRealisticDrop(ctx, 100, 100, 5, 1, false, true);

    const stringFills = fillStyles.filter((s) => typeof s === 'string');
    const stringStrokes = strokeStyles.filter((s) => typeof s === 'string');

    expect(stringFills.some((s) => s.includes('rgba(0, 10, 25'))).toBe(false);
    expect(stringFills.some((s) => s.includes('rgba(30, 64, 175, 0.07)'))).toBe(true);
    expect(stringStrokes.some((s) => s.includes('rgba(12, 30, 54'))).toBe(false);
  });

  it('auto-detects data-theme="light" and respects theme="dark" override', () => {
    document.documentElement.setAttribute('data-theme', 'light');

    render(RainParticleCanvas, { playing: true });
    rafCallbacks[0]?.(100);
    expect(fillStyles.some((s) => typeof s === 'string' && s.includes('rgba(0, 10, 25'))).toBe(false);
    expect(fillStyles.some((s) => typeof s === 'string' && s.includes('rgba(30, 64, 175, 0.07)'))).toBe(true);

    fillStyles.length = 0;
    rafCallbacks.length = 0;

    render(RainParticleCanvas, { playing: true, theme: 'dark' });
    rafCallbacks[0]?.(100);
    expect(fillStyles.some((s) => typeof s === 'string' && s.includes('rgba(0, 10, 25'))).toBe(true);
  });
});
