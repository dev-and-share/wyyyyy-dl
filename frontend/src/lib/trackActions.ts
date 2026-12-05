import { api } from './api';
import { t } from './i18n';
import { cacheTrackToBrowser } from './pwaCache.svelte';
import { showToast as defaultShowToast } from './toast.svelte';
import { getTrackSourceStatus } from './trackStatus.svelte';
import { DEFAULT_VINYL_COVER, formatArtist } from './utils';

export type ToastFn = (msg: string, type?: string, duration?: number) => void;

export interface TrackQueueContext {
  fallbackArtist?: string;
  fallbackCover?: string;
  curTrack?: any;
}

/**
 * Build a normalized playable queue item from a raw track object.
 */
export function buildPlayQueueItem(
  track: any,
  ctx: TrackQueueContext = {}
): { id: any; name: string; artist: string; cover: string; isLocal: boolean } {
  const artist = formatArtist(track.artist || track.ar || track.artists || ctx.fallbackArtist || '');
  const status = getTrackSourceStatus(track.id, track.isLocal, ctx.curTrack);
  return {
    id: track.id,
    name: track.name,
    artist,
    cover: track.picUrl || track.al?.picUrl || ctx.fallbackCover || DEFAULT_VINYL_COVER,
    isLocal: status.isLocal
  };
}

/**
 * Submit a single-track download task to the backend and display status toast.
 */
export async function submitSingleTrackDownload(
  id: string,
  name?: string,
  toastFn: ToastFn = defaultShowToast
): Promise<void> {
  try {
    const res = await api.downloadSingle(id);
    const task = res?.data;
    const songName = task?.name || name || t('common.unknownSong');
    if (task?.status === 'SKIP') {
      toastFn(
        t('download.skippedWithName', {
          name: songName,
          reason: task.errorMsg || t('download.skipReasonPreviewOrExist')
        }),
        'warning',
        3000
      );
    } else if (task?.status === 'FAILED') {
      toastFn(
        t('download.failedWithName', {
          name: songName,
          reason: task.errorMsg || t('download.failReasonExecuteError')
        }),
        'error',
        3000
      );
    } else {
      toastFn(t('download.submitSuccessWithName', { name: songName }), 'info', 2000);
    }
    window.dispatchEvent(new CustomEvent('wyy:download-submitted'));
  } catch (e: any) {
    toastFn(t('download.requestFailed', { error: e?.message || e }), 'error');
  }
}

/**
 * Cache a single track into browser offline storage and notify the user.
 */
export async function cacheSingleTrack(
  item: { id: string | number; name: string; artist?: string; cover?: string; album?: string },
  toastFn: ToastFn = defaultShowToast
): Promise<void> {
  try {
    const res = await cacheTrackToBrowser({
      id: item.id,
      name: item.name,
      artist: item.artist || '',
      cover: item.cover || DEFAULT_VINYL_COVER,
      album: item.album || ''
    });
    toastFn(
      res.msg || (res.success ? t('search.cachedToBrowser') : t('common.failed')),
      res.success ? 'success' : 'error'
    );
  } catch (e: any) {
    toastFn(t('search.cacheFailedWithMsg', { message: e?.message || e }), 'error');
  }
}

/**
 * Cache multiple tracks into browser offline storage sequentially and return success count.
 */
export async function batchCacheTracks(
  items: Array<{ id: string | number; name: string; artist?: string; cover?: string; album?: string }>
): Promise<number> {
  let successCount = 0;
  for (const item of items) {
    try {
      const res = await cacheTrackToBrowser({
        id: item.id,
        name: item.name,
        artist: item.artist || '',
        cover: item.cover || DEFAULT_VINYL_COVER,
        album: item.album || ''
      });
      if (res.success) successCount++;
    } catch {}
  }
  return successCount;
}
