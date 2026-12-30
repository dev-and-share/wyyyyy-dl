import { api } from '../api';
import { likeState, isTrackLiked } from '../likeStore.svelte';
import { addTrackToLocalPlaylist, isLocalPlaylist } from '../localPlaylistStore.svelte';
import { removeTrackFromCurrentPlaylist, updatePlaylistTrackCount } from '../playlist.svelte';
import { deleteApiCache, setApiCache } from '../utils';
import { deleteSkipRecords, isNeteaseSkipItem, type SkipRecordItem } from './skipRecords.svelte';

export interface BatchUnlikeResult {
  removed: number;
  skipped: number;
  failed: number;
}

export interface BatchMoveOptions {
  targetPlaylistId: string;
  targetPlaylistType: 'netease' | 'local';
  removeFromLiked?: boolean;
  removeFromSourcePlaylist?: boolean;
  clearSkipRecords?: boolean;
}

export interface BatchMoveResult {
  added: number;
  unliked: number;
  removedFromSource: number;
  clearedRecords: number;
  failed: number;
  skippedIncompatible: number;
}

/**
 * Batch unlike both Netease red-heart songs and local favorites tracks.
 */
export async function batchUnlikeSkipItems(items: SkipRecordItem[]): Promise<BatchUnlikeResult> {
  const result: BatchUnlikeResult = { removed: 0, skipped: 0, failed: 0 };
  const nextLiked = new Set(likeState.likedSet);
  const nextExt = new Set(likeState.likedExtSet);
  let neteaseChanged = false;
  let extChanged = false;

  for (const item of items) {
    const liked = isTrackLiked(item.songId, item.songName, item.artist);
    if (!liked) {
      result.skipped++;
      continue;
    }

    if (isNeteaseSkipItem(item)) {
      const numId = Number(item.songId);
      try {
        const res = await api.like(numId, false, item.songName, item.artist);
        if (res?.code && res.code !== '000000') {
          result.failed++;
        } else {
          nextLiked.delete(numId);
          neteaseChanged = true;
          result.removed++;
        }
      } catch {
        result.failed++;
      }
    } else {
      try {
        const res = await api.localPlaylistRemoveTrack('local_favorites', item.songId, item.songName, item.artist);
        if (res?.code && res.code !== '000000') {
          result.failed++;
        } else {
          if (item.songId) nextExt.delete(String(item.songId));
          if (item.songName && item.artist) {
            nextExt.delete(`${item.songName.trim()}___${item.artist.trim()}`);
          }
          extChanged = true;
          result.removed++;
        }
      } catch {
        result.failed++;
      }
    }
  }

  if (neteaseChanged) {
    likeState.likedSet = nextLiked;
    setApiCache('liked_song_ids', Array.from(nextLiked));
  }
  if (extChanged) {
    likeState.likedExtSet = nextExt;
  }
  return result;
}

/**
 * Batch add/move skipped items into a target Netease or local archive playlist,
 * optionally unliking them, removing them from their recorded source playlist,
 * and clearing their skip records.
 */
export async function batchMoveSkipItemsToPlaylist(
  items: SkipRecordItem[],
  opts: BatchMoveOptions
): Promise<BatchMoveResult> {
  const result: BatchMoveResult = {
    added: 0,
    unliked: 0,
    removedFromSource: 0,
    clearedRecords: 0,
    failed: 0,
    skippedIncompatible: 0
  };
  if (!items.length || !opts.targetPlaylistId) return result;

  const succeededItems: SkipRecordItem[] = [];

  if (opts.targetPlaylistType === 'netease') {
    const neteaseItems = items.filter(isNeteaseSkipItem);
    result.skippedIncompatible = items.length - neteaseItems.length;
    if (neteaseItems.length > 0) {
      const ids = neteaseItems.map((i) => String(i.songId)).join(',');
      try {
        const res = await api.playlistAdd(opts.targetPlaylistId, ids);
        if (res?.code === '000000') {
          const addedCount = typeof res.data?.addedCount === 'number' ? res.data.addedCount : neteaseItems.length;
          result.added = neteaseItems.length;
          if (addedCount > 0) updatePlaylistTrackCount(opts.targetPlaylistId, addedCount);
          deleteApiCache('playlist_' + opts.targetPlaylistId);
          succeededItems.push(...neteaseItems);
        } else {
          result.failed += neteaseItems.length;
        }
      } catch {
        result.failed += neteaseItems.length;
      }
    }
  } else {
    for (const item of items) {
      const res = await addTrackToLocalPlaylist(opts.targetPlaylistId, {
        name: item.songName,
        artist: item.artist,
        filePath: item.filePath,
        coverUrl: item.coverUrl
      });
      if (res.success) {
        result.added++;
        succeededItems.push(item);
      } else {
        result.failed++;
      }
    }
    if (result.added > 0) {
      deleteApiCache('local_pl_' + opts.targetPlaylistId);
    }
  }

  if (succeededItems.length === 0) return result;

  // Optionally remove from liked list.
  if (opts.removeFromLiked) {
    const unlikeRes = await batchUnlikeSkipItems(succeededItems);
    result.unliked = unlikeRes.removed;
  }

  // Optionally remove from recorded source playlist (skip target itself and empty IDs).
  if (opts.removeFromSourcePlaylist) {
    const bySource = new Map<string, SkipRecordItem[]>();
    for (const item of succeededItems) {
      const src = (item.sourcePlaylistId || '').trim();
      if (!src || src === opts.targetPlaylistId || src === 'daily-recommend') continue;
      if (!bySource.has(src)) bySource.set(src, []);
      bySource.get(src)!.push(item);
    }
    for (const [srcId, group] of bySource.entries()) {
      if (isLocalPlaylist(srcId)) {
        for (const item of group) {
          try {
            const r = await api.localPlaylistRemoveTrack(srcId, item.songId, item.songName, item.artist);
            if (!r?.code || r.code === '000000') {
              removeTrackFromCurrentPlaylist(srcId, item.songId);
              result.removedFromSource++;
            }
          } catch {}
        }
      } else {
        const neteaseGroup = group.filter(isNeteaseSkipItem);
        if (!neteaseGroup.length) continue;
        try {
          const ids = neteaseGroup.map((i) => String(i.songId)).join(',');
          const r = await api.playlistRemove(srcId, ids);
          if (!r?.code || r.code === '000000') {
            neteaseGroup.forEach((i) => removeTrackFromCurrentPlaylist(srcId, i.songId));
            result.removedFromSource += neteaseGroup.length;
          }
        } catch {}
      }
    }
  }

  // Optionally clear skip records for moved tracks.
  if (opts.clearSkipRecords) {
    const keys = succeededItems.map((i) => i.trackKey);
    const ok = await deleteSkipRecords(keys);
    if (ok) result.clearedRecords = keys.length;
  }

  return result;
}
