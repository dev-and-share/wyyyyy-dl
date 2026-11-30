import type { Track } from '../types';
import type {
  MusicPlatformAdapter,
  PlatformCapabilities,
  ResolveTrackOptions,
  ResolvedTrackData
} from './types';
import { api } from '../api';
import { formatArtist, DEFAULT_VINYL_COVER, isLocalStreamUrl } from '../utils';
import { playlistService } from '../playlistService';
import { getTrackSourceStatus } from '../player/trackStatus.svelte';
import { t } from '../i18n';

/**
 * ☁️ 在线平台适配器 (NeteasePlatformAdapter)
 * 将专有数据结构（ar, al, songId, 专属码率等）清洗归一化为通用 Track 实体
 */
export class NeteaseAdapter implements MusicPlatformAdapter {
  readonly id = 'netease';
  readonly name = 'NetEase Cloud Music';

  readonly capabilities: PlatformCapabilities = {
    hasDailyRecommend: true,
    hasLike: true,
    hasComments: true,
    hasStats: true,
    hasPlaylists: true
  };

  normalizeTrack(item: any, overrides?: Partial<Track>): Track {
    if (!item) {
      return {
        id: 0,
        name: t('common.unknownTrack'),
        artist: t('common.unknownArtist'),
        cover: DEFAULT_VINYL_COVER,
        ...overrides
      };
    }

    const id = item.id || item.songId || 0;
    const name = item.name || item.songName || t('common.unknownTrack');
    const artist = formatArtist(item) || item.artist || item.ar_name || '';
    const cover = item.pic || item.picUrl || item.al?.picUrl || item.cover || DEFAULT_VINYL_COVER;
    const isLocal = Boolean(
      item.isLocal ||
      (item.url && isLocalStreamUrl(item.url)) ||
      getTrackSourceStatus(id, item.isLocal).isLocal
    );
    const freeTrial = Boolean(item.freeTrial);

    // 针对本地曲目如果没有预先计算 url，补全兜底 url
    let url = item.url;
    if (!url && isLocal) {
      if (item.historyId) {
        url = `/v3/stream?historyId=${item.historyId}`;
      } else if (item.filePath) {
        url = `/v3/stream?path=${encodeURIComponent(item.filePath)}`;
      }
    }

    return {
      id,
      name,
      artist,
      cover,
      url,
      lyric: item.lyric,
      isLocal,
      freeTrial,
      freeTrialDuration: item.freeTrialDuration,
      br: item.br,
      level: item.level,
      size: item.size,
      ...overrides
    };
  }

  async resolveTrack(
    id: string | number,
    options?: ResolveTrackOptions
  ): Promise<ResolvedTrackData> {
    const level = options?.level || 'lossless';
    const j = await api.songV1(String(id), level, options?.name, options?.artist);
    const song = j?.data;

    if (!song) {
      return {
        unplayable: true,
        unplayableReason: t('player.getInfoFailed'),
        raw: j
      };
    }

    const isServerLocal = Boolean(song.isLocal === true || (song.url && isLocalStreamUrl(song.url)));
    const isUnplayable = !song.url;
    const unplayableReason = isUnplayable
      ? song.unplayableReason ||
        (song.status === 404 ? t('player.regionOrCopyrightRestricted') : t('player.noPlayableSource'))
      : undefined;

    const resolvedArtist =
      song.ar_name ||
      (song.rawData && formatArtist(song.rawData)) ||
      (song.ar && formatArtist(song.ar));
    const resolvedAlbum = song.al_name || song.al?.name;

    return {
      url: song.url || '',
      name: song.name,
      artist: resolvedArtist,
      album: resolvedAlbum,
      cover: song.pic || song.picUrl || song.al?.picUrl || song.cover,
      lyric: song.lyric,
      lyricSource: song.lyricSource,
      isLocal: isServerLocal,
      freeTrial: isServerLocal ? false : song.freeTrial === true,
      freeTrialDuration: song.freeTrialDuration,
      unplayable: isUnplayable,
      unplayableReason,
      br: song.br,
      level: song.level,
      size: song.size,
      raw: song
    };
  }

  async getPlaylist(id: string | number): Promise<any> {
    return playlistService.getDetail(id);
  }

  async getMyPlaylists(): Promise<any> {
    return api.myPlaylist();
  }

  async getRecommendSongs(): Promise<any> {
    return api.recommendSongs();
  }

  async search(keyword: string, type = '1', limit: string | number = '30'): Promise<any> {
    return api.search(keyword, String(type), String(limit));
  }

  async getAlbum(id: string | number): Promise<any> {
    return api.album(String(id));
  }

  async getArtist(id: string | number): Promise<any> {
    return api.artist(String(id));
  }

  async getSongStats(id: string | number): Promise<any> {
    return api.songStats(id);
  }

  async getSongComments(id: string | number, offset = 0, limit = 20): Promise<any> {
    return api.songComments(id, offset, limit);
  }

  async like(id: number | string, like: boolean, name?: string, artist?: string): Promise<any> {
    return api.like(Number(id), like, name, artist);
  }

  async getLikeList(): Promise<any> {
    return api.likeList();
  }
}
