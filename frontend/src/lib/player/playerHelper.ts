import { api } from '../api';
import type { Track } from '../types';
import { cachedSongIdSet } from '../library/pwaCache.svelte';
import { markSongDownloaded } from './trackStatus.svelte';
import { taskState } from '../taskStore.svelte';
import { recordPlaylistPlay } from '../playlist.svelte';
import { playerStore, type SetQueueOptions } from './playerStore.svelte';
import { playbackTelemetry } from './playbackTelemetry.svelte';
import { platformAdapter, musicFreeAdapter } from '../adapters';
import { showToast } from '../toast.svelte';
import { t } from '../i18n';
import { isLocalStreamUrl } from '../utils';
import { playlistService } from '../playlistService';
import { resolveFallbackFromBuiltins } from '../musicfree/plugins';
import { jumpToMusicFreeSearch } from '../router.svelte';
import {
  ONLINE_URL_TTL_MS,
  formatFallbackStreamUrl,
  withResolveTimeout,
  markTrackUrlResolved as coreMarkTrackUrlResolved,
  isTrackUrlExpired as coreIsTrackUrlExpired,
  InterruptionRecoveryController
} from 'pwa-audio-player';

export function markTrackUrlResolved(track: Track | null | undefined, now = Date.now()): void {
  coreMarkTrackUrlResolved(track, now, isLocalStreamUrl);
}

export function isTrackUrlExpired(track: Track | null | undefined, now = Date.now()): boolean {
  return coreIsTrackUrlExpired(track, now, ONLINE_URL_TTL_MS, isLocalStreamUrl);
}

export const interruptionController = new InterruptionRecoveryController({
  isLocalUrl: isLocalStreamUrl
});

/**
 * Resolve high quality URL, cover, and lyric for a track in a single optimized request
 */
export async function resolveTrackUrl(track: Track): Promise<string> {
  // 0. 防御：如果传入的 url 是易失的 blob: URL，一律重置避免跨天失效
  if (track.url && track.url.startsWith('blob:')) {
    track.url = track.id ? `/v3/stream?id=${track.id}` : '';
  }

  // 0.1 若缓存的在线直链已超过保鲜期，主动清空强制重新解析
  if (track.url && !isLocalStreamUrl(track.url) && isTrackUrlExpired(track)) {
    track.url = '';
  }

  // 1. 如果已有本地/历史流地址，保留原完整地址（含 historyId 等参数），仅在缺失封面/歌词时静默后台补齐
  if (track.url && isLocalStreamUrl(track.url)) {
    track.isLocal = true;
    if (track.id) markSongDownloaded(track.id);
    if (track.id && (!track.cover || track.cover === '/favicon.png' || !track.lyric)) {
      platformAdapter.resolveTrack(track.id, { name: track.name, artist: track.artist }).then((resolved) => {
        if (resolved.cover) track.cover = resolved.cover;
        if (resolved.lyricSource) track.lyricSource = resolved.lyricSource;
        if (resolved.lyricSource === 'none') {
          track.lyric = '';
        } else if (resolved.lyric && !track.lyric) {
          track.lyric = resolved.lyric;
        }
        if (resolved.br && !track.br) track.br = resolved.br;
        if (resolved.size && !track.size) track.size = resolved.size;
        if (resolved.level && !track.level) track.level = resolved.level;
        if (resolved.url && (resolved.url.includes('path=') || resolved.url.includes('historyId='))) {
          track.url = resolved.url;
        }
      }).catch(() => {});
    }
    return track.url;
  }

  // 1.1 🎯 本地落盘直通秒播：若已知在服务器磁盘中已下载或自身已标记为本地，直接使用本地高可靠流通道秒播
  const numId = Number(track.id);
  const isNetEaseNum = !isNaN(numId) && numId > 0 && !String(track.id).startsWith('mf_') && !String(track.id).startsWith('ext_');
  const isServerDownloaded = isNetEaseNum ? taskState.downloadedSet.has(numId) : false;
  const hasServerFile = Boolean(track.filePath && !track.filePath.startsWith('/v3/stream/online') && !track.filePath.startsWith('http'));
  if (hasServerFile || isServerDownloaded) {
    track.isLocal = true;
    track.freeTrial = false;
    track.unplayable = false;
    if (isNetEaseNum) markSongDownloaded(track.id);
    if (!track.url || !isLocalStreamUrl(track.url)) {
      track.url = `/v3/stream?id=${track.id}`;
    }
    if (track.id && (!track.cover || track.cover === '/favicon.png' || !track.lyric)) {
      platformAdapter.resolveTrack(track.id, { name: track.name, artist: track.artist }).then((resolved) => {
        if (resolved.cover) track.cover = resolved.cover;
        if (resolved.lyricSource) track.lyricSource = resolved.lyricSource;
        if (resolved.lyricSource === 'none') {
          track.lyric = '';
        } else if (resolved.lyric && !track.lyric) {
          track.lyric = resolved.lyric;
        }
        if (resolved.br && !track.br) track.br = resolved.br;
        if (resolved.size && !track.size) track.size = resolved.size;
        if (resolved.level && !track.level) track.level = resolved.level;
        if (resolved.url && (resolved.url.includes('path=') || resolved.url.includes('historyId='))) {
          track.url = resolved.url;
        }
      }).catch(() => {});
    }
    return track.url;
  }

  // 2. 断网离线状态下，若已在手机浏览器离线缓存中，直接使用标准离线流地址由 SW 拦截秒播
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (isOffline && track.id && (cachedSongIdSet.has(Number(track.id)) || cachedSongIdSet.has(String(track.id)))) {
    track.url = `/v3/stream?id=${track.id}`;
    track.isLocal = true;
    return track.url;
  }

  // 3. 在线歌曲：合并为单次请求，一次性拿齐播放 URL、高清封面与歌词
  if (!track.id) return track.url || '';
  try {
    const isMf =
      String(track.id).startsWith('mf_') ||
      Boolean(track.raw?._isMusicFree) ||
      Boolean((track as any)._isMusicFree) ||
      Boolean((track as any)._pluginHash) ||
      Boolean(track.raw?._pluginId);
    const activeAdapter = isMf ? musicFreeAdapter : platformAdapter;
    const resolved = await withResolveTimeout(
      activeAdapter.resolveTrack(track.id, { name: track.name, artist: track.artist, raw: track.raw }),
      10000
    );
    if (resolved.name && (!track.name || track.name === t('common.unknownTrack'))) {
      track.name = resolved.name;
    }
    if (resolved.cover) track.cover = resolved.cover;
    if (resolved.lyricSource) track.lyricSource = resolved.lyricSource;
    if (resolved.lyricSource === 'none') {
      track.lyric = '';
    } else if (resolved.lyric && !track.lyric) {
      track.lyric = resolved.lyric;
    }
    if (resolved.br) track.br = resolved.br;
    if (resolved.size) track.size = resolved.size;
    if (resolved.level) track.level = resolved.level;
    if (resolved.artist && (!track.artist || track.artist === t('common.unknownArtist') || track.artist === '未知歌手')) {
      track.artist = resolved.artist;
    }
    if (resolved.album) {
      track.album = resolved.album;
      if (!track.al) track.al = {};
      if (!track.al.name) track.al.name = resolved.album;
    }
    const resolvedDurationMs = Number(resolved.raw?.rawData?.dt || 0);
    if (resolvedDurationMs > 0 && !(track as any).duration) {
      (track as any).duration = resolvedDurationMs;
    }

    // 🛡️ 网易云无版权或试听截断曲目自动尝试内置官方跨源直链兜底
    const needsBuiltinFallback =
      !isMf &&
      !resolved.isLocal &&
      (resolved.unplayable || !resolved.url || (resolved.freeTrial === true && playerStore.autoSkipTrial && !track.allowTrial));
    if (needsBuiltinFallback) {
      const fallback = await withResolveTimeout(resolveFallbackFromBuiltins(track), 6000).catch(() => null);
      if (fallback?.url) {
        const proxyUrl = formatFallbackStreamUrl(fallback);
        if (proxyUrl) {
          track.url = proxyUrl;
          track.isLocal = false;
          track.unplayable = false;
          track.unplayableReason = undefined;
          track.freeTrial = false;
          track.freeTrialDuration = undefined;
          markTrackUrlResolved(track);
          playbackTelemetry.recordResolve('fallback', track, fallback.quality || 'builtin');
          return track.url;
        }
      }
    }

    if (!resolved.unplayable && resolved.url) {
      track.url = resolved.url;
      track.unplayable = false;
      if (resolved.isLocal) {
        track.isLocal = true;
        track.freeTrial = false;
        track.unplayable = false;
        markSongDownloaded(track.id);
      } else {
        track.isLocal = false;
        track.freeTrial = resolved.freeTrial === true;
        markTrackUrlResolved(track);
      }
      track.freeTrialDuration = resolved.freeTrialDuration;
      playbackTelemetry.recordResolve('ok', track, resolved.isLocal ? 'local' : 'online');
      return track.url;
    } else {
      track.unplayable = true;
      track.unplayableReason = resolved.unplayableReason || t('player.getInfoFailed');
      playbackTelemetry.recordResolve('failed', track, track.unplayableReason);
    }
  } catch (err: any) {
    track.unplayable = true;
    track.unplayableReason = t('player.networkFailed');
    const msg = String(err?.message || err || '');
    playbackTelemetry.recordResolve(msg.toLowerCase().includes('timeout') ? 'timeout' : 'failed', track, msg || 'network_exception');
  }
  return track.url || '';
}

export { preloadSurroundingTracks, preloadNextTrack } from './nextTrackPrecache';

/**
 * 🎵 解析歌单曲目并加入播放队列立即起播
 */
export async function playPlaylistTracks(
  playlistId: string,
  playlistName: string,
  onPlayQueue: (tracks: Track[], optionsOrIdx?: number | SetQueueOptions, maybePlaylistId?: string | number | null) => void,
  showToast: (m: string, t?: string, d?: number) => void
) {
  // 🛡️ 同歌单防误触保护快速通道
  if (
    playerStore.playlistId &&
    String(playerStore.playlistId) === String(playlistId) &&
    playerStore.queue.length > 0
  ) {
    if (playerStore.playing) {
      showToast(t('player.nowPlayingPlaylist', { name: playlistName }), 'info', 1500);
      return;
    } else {
      showToast(t('player.continuePlayingPlaylist', { name: playlistName }), 'info', 1500);
      playerStore.playing = true;
      return;
    }
  }

  try {
    showToast(t('player.loadingPlaylist', { name: playlistName }), 'info', 1500);
    const tracks = await playlistService.getTracks(playlistId);
    if (tracks && tracks.length > 0) {
      recordPlaylistPlay(playlistId);
      onPlayQueue(tracks.map((t: any) => toPlayerTrack(t)), {
        startIndex: 0,
        playlistId,
        isExplicitTrack: false
      });
      showToast(t('player.startPlayingPlaylistCount', { name: playlistName, count: tracks.length }), 'success', 2000);
    } else {
      showToast(t('player.emptyPlaylistNotice'), 'warning');
    }
  } catch (e: any) {
    showToast(t('player.playFailed') + ': ' + (e?.message || e), 'error');
  }
}

/**
 * Normalize raw metadata into Player Track (delegated to Platform Adapter)
 */
export function toPlayerTrack(item: any, overrides?: Partial<Track>): Track {
  return platformAdapter.normalizeTrack(item, overrides);
}

/**
 * 校验 DOM audio 当前 src 与目标 url 是否指代同一音频源
 */
export function isSameAudioSource(src: string, url: string): boolean {
  if (!src || !url) return false;
  if (src === url) return true;
  try {
    return new URL(src, window.location.href).href === new URL(url, window.location.href).href;
  } catch {
    return src.endsWith(url);
  }
}

/**
 * 延时或等待元数据加载后安全应用音频 seek
 */
export function applySeekToAudio(audioEl: HTMLAudioElement | null, target: number) {
  if (!audioEl || target <= 0) return;
  setTimeout(() => {
    if (!audioEl) return;
    try {
      if (audioEl.duration && !isNaN(audioEl.duration) && isFinite(audioEl.duration)) {
        if (target < audioEl.duration) audioEl.currentTime = target;
      } else {
        const onMeta = () => {
          try { if (audioEl && audioEl.duration && target < audioEl.duration) audioEl.currentTime = target; } catch {}
          audioEl?.removeEventListener('loadedmetadata', onMeta);
        };
        audioEl.addEventListener('loadedmetadata', onMeta);
      }
    } catch {}
  }, 60);
}

/**
 * 将文件夹自定义事件中的原生文件列表转换为标准 Track 数组
 */
export function parseFolderTracks(tracks: any[]): Track[] {
  if (!tracks?.length) return [];
  return tracks.map((item: any, i: number) => ({
    id: item.songId || item.id || `local_${Date.now()}_${i}`,
    name: item.songName || item.name || t('common.unknownTrack'),
    artist: item.artist || t('common.unknownArtist'),
    cover: item.cover || '/favicon.png',
    isLocal: true,
    url: item.url || (item.relativePath ? `/v3/history/stream?path=${encodeURIComponent(item.relativePath)}` : item.filePath ? `/v3/history/stream?path=${encodeURIComponent(item.filePath)}` : item.streamUrl || '')
  }));
}

export interface SkipTrackDecision {
  hasNext: boolean;
  nextCount: number;
}

/**
 * ⏭️ 核心跳歌与选歌逻辑：方案 1 优先自然顺次下一首；连续在线失败达阈值时，方案 2 兜底切换本地已下载曲目
 */
export function computeNextTrackOnSkip(
  failedTrack: Track,
  reason: string,
  currentSkipCount: number,
  isTrial = false
): SkipTrackDecision {
  const nextCount = currentSkipCount + 1;
  playbackTelemetry.recordAutoSkip(failedTrack, reason, isTrial, nextCount);
  const MAX_CONSECUTIVE_SKIPS = 15;
  const ONLINE_FAIL_FALLBACK_THRESHOLD = 3;

  const isVipReason = reason.includes('VIP') || reason.includes('付费') || reason.includes('版权');
  const toastAction = isVipReason
    ? {
        label: '🧩 聚合搜',
        onClick: () => {
          jumpToMusicFreeSearch(`${failedTrack.name} ${failedTrack.artist || ''}`.trim());
        }
      }
    : undefined;

  // 🛡️ 方案 2 兜底：若连续跳过在线歌曲达到阈值，且队列中存在本地/电脑已下载歌曲，直接优先切换至本地歌曲
  if (nextCount >= ONLINE_FAIL_FALLBACK_THRESHOLD) {
    const nextLocalIdx = playerStore.getNextLocalTrackIndex();
    if (nextLocalIdx >= 0 && nextLocalIdx !== playerStore.qIndex) {
      showToast(
        isTrial ? t('player.skippedTrialTrack', { name: failedTrack.name }) : t('player.autoPlayNextReason', { name: failedTrack.name, reason }),
        isTrial ? 'info' : 'warning',
        isVipReason ? 7000 : 2500,
        toastAction
      );
      playerStore.qIndex = nextLocalIdx;
      playerStore.curTime = 0;
      playerStore.save();
      return { hasNext: true, nextCount };
    }
  }

  // 🎯 方案 1 优先：正常获取下一首有效曲目
  const nextIdx = playerStore.getNextTrackIndex();
  if (nextIdx < 0 || nextIdx === playerStore.qIndex || nextCount > MAX_CONSECUTIVE_SKIPS) {
    playerStore.playing = false;
    showToast(isTrial ? t('player.trialNoMoreCompleteTracks', { name: failedTrack.name }) : t('player.noMorePlayableTracks'), 'warning', 2500);
    return { hasNext: false, nextCount: 0 };
  }

  showToast(
    isTrial ? t('player.skippedTrialTrack', { name: failedTrack.name }) : t('player.autoPlayNextReason', { name: failedTrack.name, reason }),
    isTrial ? 'info' : 'warning',
    isVipReason ? 7000 : 2500,
    toastAction
  );
  playerStore.qIndex = nextIdx;
  playerStore.curTime = 0;
  playerStore.save();
  return { hasNext: true, nextCount };
}

/**
 * 🛡️ 智能检测受限防盗链短音频（如酷我 11 秒“请在客户端播放”提示音，或 <=15s 受限截断）
 */
export async function handleRestrictedAudioCheck(
  audioDuration: number,
  activeTrack: Track | null,
  isPlaying: boolean,
  currentAudioSrc: string
): Promise<{
  isRestricted: boolean;
  fallbackUrl?: string;
  shouldSkip: boolean;
}> {
  if (!activeTrack || activeTrack.isLocal || !isPlaying) {
    return { isRestricted: false, shouldSkip: false };
  }
  const rawDuration = (activeTrack as any).duration || (activeTrack as any).dt;
  const isRestrictedShort = audioDuration > 0 && audioDuration <= 15 && (!rawDuration || rawDuration > 30000);
  if (!isRestrictedShort) {
    return { isRestricted: false, shouldSkip: false };
  }

  console.warn(`[Player] 发现受限防盗链短音频 (${Math.round(audioDuration)}s):`, activeTrack.name);
  playbackTelemetry.recordEvent('restricted_short_audio', 'warn', `dur=${Math.round(audioDuration)}s`, activeTrack);
  try {
    const fallback = await resolveFallbackFromBuiltins(activeTrack);
    const fallbackUrl = fallback?.url ? formatFallbackStreamUrl(fallback) : '';
    if (fallbackUrl && !isSameAudioSource(currentAudioSrc, fallbackUrl)) {
      return { isRestricted: true, fallbackUrl, shouldSkip: false };
    }
  } catch {}

  activeTrack.freeTrial = true;
  activeTrack.unplayable = true;
  activeTrack.unplayableReason = '受限音频(11s提示)';
  return { isRestricted: true, shouldSkip: true };
}

/**
 * 预备曲目到 Audio 标签与本地已下载状态标记
 */
export async function prepareTrackInUI(track: Track, audioEl: HTMLAudioElement | null): Promise<void> {
  if (track.filePath && track.id && !track.filePath.startsWith('/v3/stream/online')) markSongDownloaded(track.id);
  if (track.url && track.url.startsWith('blob:')) track.url = track.id ? `/v3/stream?id=${track.id}` : '';
  const url = track.url || (await resolveTrackUrl(track));
  if (url && audioEl && (!audioEl.src || audioEl.src === window.location.href || audioEl.src.startsWith('blob:') || !isSameAudioSource(audioEl.src, url))) {
    audioEl.src = url;
  }
}

/**
 * 补齐云端歌曲缺失歌词
 */
export function fetchMissingLyric(tr: Track | null): void {
  const numId = Number(tr?.id);
  if (tr?.id && (!tr.lyric || !tr.br) && !isNaN(numId) && numId > 0 && !String(tr.id).startsWith('mf_')) {
    api.songV1(String(tr.id), 'lossless').then((j: any) => {
      if (j?.data && playerStore.activeTrack?.id === tr.id) {
        if (j.data.lyricSource) {
          tr.lyricSource = j.data.lyricSource;
          playerStore.activeTrack.lyricSource = j.data.lyricSource;
        }
        if (j.data.lyricSource === 'none') {
          tr.lyric = '';
          playerStore.activeTrack.lyric = '';
        } else if (j.data.lyric) {
          tr.lyric = j.data.lyric;
          playerStore.activeTrack.lyric = j.data.lyric;
        }
        if (j.data.br && !tr.br) {
          tr.br = j.data.br;
          playerStore.activeTrack.br = j.data.br;
        }
        if (j.data.size && !tr.size) {
          tr.size = j.data.size;
          playerStore.activeTrack.size = j.data.size;
        }
        if (j.data.level && !tr.level) {
          tr.level = j.data.level;
          playerStore.activeTrack.level = j.data.level;
        }
      }
    }).catch(() => {});
  }
}

/**
 * Syncs downloaded status or submits auto-download when playing a track without spamming toast if skipped.
 */
export function triggerAutoDownloadOnPlay(targetTrack: Track | null | undefined): void {
  if (!targetTrack?.id) return;
  if (targetTrack.isLocal) {
    markSongDownloaded(targetTrack.id);
    return;
  }
  if (targetTrack.freeTrial) return;
  api.downloadSingle(String(targetTrack.id)).then((res: any) => {
    const task = res?.data;
    if (task?.status === 'SKIP') {
      if (task.errorMsg?.includes('已存在') || task.errorMsg?.includes('磁盘中')) {
        markSongDownloaded(targetTrack.id);
        targetTrack.isLocal = true;
      }
      return;
    }
    if (task?.status === 'FAILED') return;
    showToast(t('player.addedAutoDownload', { name: targetTrack.name || t('common.song') }), 'info', 2000);
    window.dispatchEvent(new CustomEvent('wyy:download-submitted'));
  }).catch(() => {});
}



