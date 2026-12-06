import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * 🌐 serverStatus 状态机契约测试：
 * 主动探测 / 被动上报 / 离线恢复事件广播 三条链路
 */

type ServerStatusModule = typeof import('./serverStatus.svelte');

async function loadFreshModule(): Promise<ServerStatusModule> {
  vi.resetModules();
  return await import('./serverStatus.svelte');
}

function mockFetchOk() {
  globalThis.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ code: '000000', data: { status: 'UP' } })
  }) as any;
}

function mockFetchNetworkError() {
  globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as any;
}

function mockFetchProxyHtmlError() {
  // Vite 代理在后端未启动时返回 500 + HTML 错误页
  globalThis.fetch = vi.fn().mockResolvedValue({
    ok: false,
    status: 500,
    json: async () => {
      throw new SyntaxError('Unexpected token <');
    }
  }) as any;
}

describe('serverStatus watcher', () => {
  let mod: ServerStatusModule;
  const originalOnLine = navigator.onLine;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    // 停止可能残留的离线重连轮询，避免测试间泄漏定时器
    mod?.noteApiSuccess();
    Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true });
    vi.restoreAllMocks();
  });

  it('starts as unknown and turns online on successful health probe', async () => {
    mod = await loadFreshModule();
    expect(mod.serverStatus.status).toBe('unknown');
    mockFetchOk();
    const status = await mod.probeServer();
    expect(status).toBe('online');
    expect(mod.serverStatus.consecutiveFailures).toBe(0);
  });

  it('turns offline on network-level failure and records reason server-unreachable', async () => {
    mod = await loadFreshModule();
    mockFetchNetworkError();
    const status = await mod.probeServer();
    expect(status).toBe('offline');
    expect(mod.serverStatus.reason).toBe('server-unreachable');
    expect(mod.serverStatus.consecutiveFailures).toBeGreaterThan(0);
  });

  it('treats non-JSON proxy error page as offline (backend not started under vite dev)', async () => {
    mod = await loadFreshModule();
    mockFetchProxyHtmlError();
    const status = await mod.probeServer();
    expect(status).toBe('offline');
  });

  it('marks reason device-offline when navigator.onLine is false', async () => {
    mod = await loadFreshModule();
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    mod.noteApiNetworkFailure();
    expect(mod.serverStatus.status).toBe('offline');
    expect(mod.serverStatus.reason).toBe('device-offline');
  });

  it('passive noteApiSuccess recovers to online and broadcasts wyy:server-online only on offline->online', async () => {
    mod = await loadFreshModule();
    const events: string[] = [];
    const onOnline = () => events.push('online');
    const onOffline = () => events.push('offline');
    window.addEventListener('wyy:server-online', onOnline);
    window.addEventListener('wyy:server-offline', onOffline);

    // 首次成功：unknown -> online，不应广播恢复事件（启动期无需重载数据）
    mod.noteApiSuccess();
    expect(mod.serverStatus.status).toBe('online');
    expect(events).toEqual([]);

    // 网络失败：-> offline，广播离线事件
    mod.noteApiNetworkFailure();
    expect(mod.serverStatus.status).toBe('offline');
    expect(mod.serverStatus.consecutiveFailures).toBe(1);
    expect(events).toContain('offline');

    // 恢复：-> online，广播恢复事件且清零连续失败计数
    mod.noteApiSuccess();
    expect(mod.serverStatus.status).toBe('online');
    expect(mod.serverStatus.consecutiveFailures).toBe(0);
    expect(events).toContain('online');

    window.removeEventListener('wyy:server-online', onOnline);
    window.removeEventListener('wyy:server-offline', onOffline);
  });

  it('isServerOffline reflects current state', async () => {
    mod = await loadFreshModule();
    expect(mod.isServerOffline()).toBe(false);
    mod.noteApiNetworkFailure();
    expect(mod.isServerOffline()).toBe(true);
  });

  it('concurrent probeServer calls are deduplicated into a single fetch', async () => {
    mod = await loadFreshModule();
    mockFetchOk();
    await Promise.all([mod.probeServer(), mod.probeServer(), mod.probeServer()]);
    expect((globalThis.fetch as any).mock.calls.length).toBe(1);
  });
});