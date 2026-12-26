import type { Track } from '../types';
import { cachedSongIdSet, PWA_CACHE_NAME } from '../library/pwaCache.svelte';
import { serverStatus } from '../serverStatus.svelte';
import { isForceOffline } from '../forceOffline.svelte';
import { playerStore } from './playerStore.svelte';
import { showToast } from '../toast.svelte';
import { t } from '../i18n';
import { ONLINE_URL_TTL_MS, isTrackUrlExpired as coreIsTrackUrlExpired } from 'pwa-audio-player';
import { isLocalStreamUrl } from '../utils';

const offlineBlobUrlCache = new Map<string, string>();
const activeOfflineBlobUrls = new Set<string>();

/**
 * 判断该 blob: URL 是否由当前会话的离线缓存解析生成（避免误重置）
 */
export function isActiveOfflineBlobUrl(url: string | null | undefined): boolean {
  return Boolean(url && activeOfflineBlobUrls.has(url));
}

/**
 * 判断曲目当前缓存的 url 是否已失效（含在线直链过期，以及后端失联时残留的 /v3/ 后端直连地址）
 */
export function shouldClearStaleTrackUrl(track: Track | null | undefined, hasPreloadedBlob = false): boolean {
  if (!track?.url || hasPreloadedBlob) return false;
  if (!track.isLocal && coreIsTrackUrlExpired(track, Date.now(), ONLINE_URL_TTL_MS, isLocalStreamUrl)) return true;
  if (isForceOffline() && track.url.startsWith('/v3/')) return true;
  const isDeviceOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  return serverStatus.status === 'offline' && isDeviceOnline && track.url.startsWith('/v3/');
}

/**
 * 🌐 断网或后端失联状态下，从浏览器离线缓存直接解析可播放地址：
 * - 设备断网：返回 /v3/stream?id=...，由 sw.js 构造 Range 206 响应；
 * - 设备在线但后端失联：sw.js 为兼容 iOS AVPlayer 在线直通网络，故直接读 CacheStorage 生成 blob: URL。
 */
export async function resolveFromBrowserCache(track: Track): Promise<string | null> {
  if (!track.id) return null;
  const inCacheSet = cachedSongIdSet.has(Number(track.id)) || cachedSongIdSet.has(String(track.id));
  if (!inCacheSet) return null;

  const isDeviceOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (isDeviceOffline) {
    track.url = `/v3/stream?id=${track.id}`;
    track.isLocal = true;
    track.unplayable = false;
    return track.url;
  }

  if (typeof caches === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }

  const key = `/v3/stream?id=${track.id}`;
  const existingBlob = offlineBlobUrlCache.get(key);
  if (existingBlob) {
    track.url = existingBlob;
    track.isLocal = true;
    track.unplayable = false;
    return existingBlob;
  }

  try {
    const cache = await caches.open(PWA_CACHE_NAME);
    const matched = (await cache.match(key)) || (track.url ? await cache.match(track.url) : undefined);
    if (!matched) return null;
    const blob = await matched.blob();
    if (!blob || blob.size === 0) return null;
    const blobUrl = URL.createObjectURL(blob);
    offlineBlobUrlCache.set(key, blobUrl);
    activeOfflineBlobUrls.add(blobUrl);
    track.url = blobUrl;
    track.isLocal = true;
    track.unplayable = false;
    return blobUrl;
  } catch {
    return null;
  }
}

/**
 * 🌐 后端服务器离线跳歌止损：仅允许切向浏览器离线缓存曲目，无缓存则立即停播并提示
 */
export function computeOfflineSkipDecision(
  failedTrack: Track,
  nextCount: number,
  isTrial: boolean
): { hasNext: boolean; nextCount: number } {
  const offlineIdx = playerStore.getNextOfflineCachedTrackIndex();
  if (offlineIdx >= 0 && offlineIdx !== playerStore.qIndex) {
    showToast(
      isTrial
        ? t('player.skippedTrialTrack', { name: failedTrack.name })
        : t('player.autoPlayNextReason', { name: failedTrack.name, reason: t('error.serverOfflineShort') }),
      isTrial ? 'info' : 'warning',
      2500
    );
    playerStore.qIndex = offlineIdx;
    playerStore.curTime = 0;
    playerStore.save();
    return { hasNext: true, nextCount };
  }
  playerStore.playing = false;
  showToast(t('error.serverOfflineNoPlayable'), 'error', 4000);
  return { hasNext: false, nextCount: 0 };
}
