import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { playerStore } from './playerStore.svelte';
import { computeNextTrackOnSkip, resolveTrackUrl } from './playerHelper';
import { serverStatus } from '../serverStatus.svelte';
import { cachedSongIdSet } from '../library/pwaCache.svelte';
import { api } from '../api';
import type { Track } from '../types';

vi.mock('../api', () => ({
  api: {
    songV1: vi.fn().mockResolvedValue({ code: '000000', data: {} }),
    downloadSingle: vi.fn().mockResolvedValue({ code: 200 })
  }
}));

vi.mock('../musicfree/plugins', () => ({
  resolveFallbackFromBuiltins: vi.fn().mockResolvedValue(null),
  builtinPlugins: []
}));

function mkTrack(id: number, name: string): Track {
  return { id, name, artist: 'A', url: '', cover: '' } as Track;
}

/**
 * 🌐 后端服务器离线时的跳歌止损契约：
 * 不再无限顺次跳歌空转，仅切向浏览器离线缓存曲目，无缓存则立即停止播放
 */
describe('computeNextTrackOnSkip with server offline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    playerStore.clearQueue();
    playerStore.playMode = 'list';
    cachedSongIdSet.clear();
    serverStatus.status = 'unknown';
  });

  afterEach(() => {
    serverStatus.status = 'unknown';
    playerStore.clearQueue();
  });

  it('stops playback immediately when server is offline and no browser-cached track exists', () => {
    serverStatus.status = 'offline';
    playerStore.setQueue([mkTrack(101, 'Online A'), mkTrack(102, 'Online B')], 0);

    const decision = computeNextTrackOnSkip(playerStore.queue[0], 'network', 0);

    expect(decision.hasNext).toBe(false);
    expect(playerStore.playing).toBe(false);
  });

  it('jumps to the next browser-cached track instead of chaining through online tracks', () => {
    serverStatus.status = 'offline';
    playerStore.setQueue([mkTrack(101, 'Online A'), mkTrack(201, 'Cached B'), mkTrack(103, 'Online C')], 0);
    cachedSongIdSet.add(201);

    const decision = computeNextTrackOnSkip(playerStore.queue[0], 'network', 0);

    expect(decision.hasNext).toBe(true);
    expect(playerStore.qIndex).toBe(1);
    expect(playerStore.activeTrack?.id).toBe(201);
  });

  it('keeps legacy sequential skip behaviour when server status is not offline', () => {
    serverStatus.status = 'online';
    playerStore.setQueue([mkTrack(101, 'Online A'), mkTrack(102, 'Online B')], 0);
    playerStore.playing = true;

    const decision = computeNextTrackOnSkip(playerStore.queue[0], 'network', 0);

    expect(decision.hasNext).toBe(true);
    expect(playerStore.qIndex).toBe(1);
    expect(playerStore.playing).toBe(true);
  });

  it('resolves browser-cached track to blob URL when server is offline even if device is online', async () => {
    serverStatus.status = 'offline';
    cachedSongIdSet.add(202);
    const fakeBlob = new Blob(['audio-bytes'], { type: 'audio/mpeg' });
    const createObjectUrlSpy = vi.fn().mockReturnValue('blob:http://localhost/cached-202');
    const origCreateObjectURL = URL.createObjectURL;
    const origCaches = (globalThis as any).caches;
    URL.createObjectURL = createObjectUrlSpy;
    (globalThis as any).caches = {
      open: vi.fn().mockResolvedValue({
        match: vi.fn().mockResolvedValue({ blob: async () => fakeBlob })
      })
    };

    try {
      const track = mkTrack(202, 'Cached Online-Device Track');
      const url = await resolveTrackUrl(track);
      expect(url).toBe('blob:http://localhost/cached-202');
      expect(track.isLocal).toBe(true);
      expect(api.songV1).not.toHaveBeenCalled();
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      (globalThis as any).caches = origCaches;
    }
  });

  it('fails fast without calling songV1 when server is offline and track has no browser cache', async () => {
    serverStatus.status = 'offline';
    const track = mkTrack(303, 'Uncached Track');

    const url = await resolveTrackUrl(track);

    expect(url).toBe('');
    expect(track.unplayable).toBe(true);
    expect(api.songV1).not.toHaveBeenCalled();
  });
});