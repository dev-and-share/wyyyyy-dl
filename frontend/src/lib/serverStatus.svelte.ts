/**
 * 🌐 后端服务器连接状态机 (Server Status Watcher)
 *
 * 解决「后端未启动时前端永远 loading、无任何报错」的盲区：
 * 1. 主动探测：GET /v3/health 轻量健康检查接口（4s 超时），判定后端存活；
 * 2. 被动感知：api.ts 每次请求成功/网络失败实时上报，无需等下一次轮询；
 * 3. 断线自动恢复：离线期间每 5s 静默重连探测，恢复瞬间广播 wyy:server-online；
 * 4. 状态广播：wyy:server-offline / wyy:server-online / wyy:server-status-changed，
 *    供全局横幅、播放器跳歌止损与各视图自动重新拉取数据订阅。
 *
 * 注意：本模块刻意不依赖 api.ts（避免循环引用），健康探测使用原生 fetch。
 */

import { isForceOffline } from './forceOffline.svelte';

export type ServerConnectionStatus = 'unknown' | 'online' | 'offline';
export type ServerOfflineReason = 'device-offline' | 'server-unreachable';

export const serverStatus = $state<{
  status: ServerConnectionStatus;
  reason: ServerOfflineReason;
  lastCheckedAt: number;
  consecutiveFailures: number;
}>({
  status: 'unknown',
  reason: 'server-unreachable',
  lastCheckedAt: 0,
  consecutiveFailures: 0
});

const HEALTH_PATH = '/v3/health';
const PROBE_TIMEOUT_MS = 4000;
const RECOVERY_POLL_INTERVAL_MS = 5000;
/** 回到前台时距上次探测超过该间隔才重新探测，避免频繁切 Tab 打爆接口 */
const REFRESH_THRESHOLD_MS = 30_000;

let probeInFlight: Promise<void> | null = null;
let recoveryTimer: ReturnType<typeof setInterval> | null = null;
let watcherInitialized = false;

function isDeviceOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** 原生 fetch 探测健康接口：仅 200 + 统一 JSON code=000000 视为存活 */
async function fetchHealth(): Promise<boolean> {
  if (typeof fetch !== 'function') return false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const r = await fetch(`${HEALTH_PATH}?t=${Date.now()}`, { signal: ctrl.signal, cache: 'no-store' });
    if (!r.ok) return false;
    const j = await r.json().catch(() => null);
    return j?.code === '000000';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function emit(name: string, detail?: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  } catch {
    // 忽略事件派发异常（如测试环境）
  }
}

function applyStatus(next: ServerConnectionStatus, reason: ServerOfflineReason = serverStatus.reason): void {
  serverStatus.lastCheckedAt = Date.now();
  if (next === serverStatus.status) {
    serverStatus.reason = reason;
    return;
  }
  const prev = serverStatus.status;
  serverStatus.status = next;
  serverStatus.reason = reason;
  emit('wyy:server-status-changed', { status: next, prev, reason });
  if (next === 'offline') {
    startRecoveryPolling();
    emit('wyy:server-offline', { prev, reason });
  } else if (next === 'online') {
    stopRecoveryPolling();
    // 仅在「离线 → 在线」恢复瞬间广播，启动时 unknown → online 不触发数据重载
    if (prev === 'offline') emit('wyy:server-online', { reason });
  }
}

async function doProbe(): Promise<void> {
  const ok = await fetchHealth();
  if (ok) {
    serverStatus.consecutiveFailures = 0;
    applyStatus('online');
  } else {
    serverStatus.consecutiveFailures += 1;
    applyStatus('offline', isDeviceOffline() ? 'device-offline' : 'server-unreachable');
  }
}

/**
 * 🔄 主动探测后端存活状态（幂等并发去重），返回探测后的最新状态
 */
export async function probeServer(): Promise<ServerConnectionStatus> {
  if (isForceOffline()) {
    return serverStatus.status;
  }
  if (!probeInFlight) {
    probeInFlight = doProbe().finally(() => {
      probeInFlight = null;
    });
  }
  await probeInFlight;
  return serverStatus.status;
}

/**
 * ✅ api.ts 被动上报：任意 /v3 接口返回合法 JSON 即证明后端存活
 */
export function noteApiSuccess(): void {
  serverStatus.lastCheckedAt = Date.now();
  serverStatus.consecutiveFailures = 0;
  if (serverStatus.status !== 'online') applyStatus('online');
}

/**
 * ❌ api.ts 被动上报：fetch 网络层失败 / 响应非 JSON（代理错误页、服务未启动等）
 */
export function noteApiNetworkFailure(): void {
  serverStatus.consecutiveFailures += 1;
  if (serverStatus.status !== 'offline') {
    applyStatus('offline', isDeviceOffline() ? 'device-offline' : 'server-unreachable');
  } else {
    serverStatus.reason = isDeviceOffline() ? 'device-offline' : 'server-unreachable';
  }
}

function startRecoveryPolling(): void {
  if (recoveryTimer !== null || typeof window === 'undefined') return;
  recoveryTimer = setInterval(() => {
    if (isForceOffline()) return;
    probeServer().catch(() => {});
  }, RECOVERY_POLL_INTERVAL_MS);
}

function stopRecoveryPolling(): void {
  if (recoveryTimer !== null) {
    clearInterval(recoveryTimer);
    recoveryTimer = null;
  }
}

/**
 * 🚀 启动全局服务器状态监听（App 挂载时调用一次）：
 * 首次探测 + 浏览器上/下线事件 + 回到前台超龄自动重探
 */
export function initServerStatusWatcher(): void {
  if (watcherInitialized || typeof window === 'undefined') return;
  watcherInitialized = true;

  probeServer().catch(() => {});

  window.addEventListener('online', () => {
    probeServer().catch(() => {});
  });
  window.addEventListener('offline', () => {
    noteApiNetworkFailure();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - serverStatus.lastCheckedAt > REFRESH_THRESHOLD_MS) {
      probeServer().catch(() => {});
    }
  });
}

/** 非响应式便捷判断：后端当前是否处于离线状态 */
export function isServerOffline(): boolean {
  return serverStatus.status === 'offline';
}