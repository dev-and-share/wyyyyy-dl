import { api } from '../api';
import type { Track } from '../types';
import { markSongDownloaded } from './trackStatus.svelte';
import { playerStore } from './playerStore.svelte';
import { platformAdapter } from '../adapters';
import { showToast } from '../toast.svelte';
import { isForceOffline } from '../forceOffline.svelte';
import { t } from '../i18n';

/**
 * 静默后台补齐本地/已下载曲目缺失的封面、歌词与音质信息
 */
export function enrichLocalTrackMetaAsync(track: Track): void {
  if (isForceOffline()) return;
  if (!track.id || (track.cover && track.cover !== '/favicon.png' && track.lyric)) return;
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

/**
 * 补齐云端歌曲缺失歌词
 */
export function fetchMissingLyric(tr: Track | null): void {
  if (isForceOffline()) return;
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
  if (isForceOffline() || !targetTrack?.id) return;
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
