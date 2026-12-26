import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setForceOffline, isForceOffline, forceOfflineState } from './forceOffline.svelte';
import { resolveTrackUrl, triggerAutoDownloadOnPlay, fetchMissingLyric, computeNextTrackOnSkip } from './player/playerHelper';
import { cachedSongIdSet, PWA_CACHE_NAME } from './library/pwaCache.svelte';
import { serverStatus, probeServer } from './serverStatus.svelte';
import { playerStore } from './player/playerStore.svelte';
import { handleTrackEndedScrobble } from './player/scrobble';
import { api } from './api';
import type { Track } from './types';

vi.mock('./api', () => ({
  api: {
    songV1: vi.fn().mockResolvedValue({ code: '000000', data: { url: 'https://cdn.example/online.mp3' } }),
    downloadSingle: vi.fn().mockResolvedValue({ code: '000000', data: {} }),
    scrobble: vi.fn().mockResolvedValue({ code: '000000', data: true })
  }
}));

describe('Force Offline Mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    cachedSongIdSet.clear();
    playerStore.clearQueue();
    serverStatus.status = 'online';
    setForceOffline(false);
  });

  afterEach(() => {
    setForceOffline(false);
    cachedSongIdSet.clear();
    vi.restoreAllMocks();
    if ('caches' in window) delete (window as any).caches;
  });

  it('persists force offline toggle and syncs playerStore.offlineOnly filter', () => {
    expect(isForceOffline()).toBe(false);
    expect(playerStore.offlineOnly).toBe(false);

    setForceOffline(true);
    expect(forceOfflineState.enabled).toBe(true);
    expect(localStorage.getItem('wyy_force_offline_mode')).toBe('true');
    expect(playerStore.offlineOnly).toBe(true);

    setForceOffline(false);
    expect(forceOfflineState.enabled).toBe(false);
    expect(localStorage.getItem('wyy_force_offline_mode')).toBe('false');
    expect(playerStore.offlineOnly).toBe(false);
  });

  it('strictly resolves from CacheStorage when ON even while server is online, and refuses uncached tracks without API calls', async () => {
    const cacheMap = new Map<string, Response>();
    (window as any).caches = {
      open: vi.fn().mockImplementation(async (name: string) => {
        expect(name).toBe(PWA_CACHE_NAME);
        return {
          match: vi.fn(async (k: string) => cacheMap.get(k))
        };
      })
    };
    cacheMap.set('/v3/stream?id=101', new Response(new Blob([new Uint8Array(1024)], { type: 'audio/mpeg' })));
    cachedSongIdSet.add(101);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:http://localhost/offline-101');

    setForceOffline(true);

    const cachedTrack: Track = { id: 101, name: 'Cached', artist: 'A', url: '/v3/stream?id=101' };
    const url1 = await resolveTrackUrl(cachedTrack);
    expect(url1).toBe('blob:http://localhost/offline-101');
    expect(api.songV1).not.toHaveBeenCalled();

    const uncachedTrack: Track = { id: 202, name: 'Uncached', artist: 'B', url: '/v3/stream?id=202' };
    const url2 = await resolveTrackUrl(uncachedTrack);
    expect(url2).toBe('');
    expect(uncachedTrack.unplayable).toBe(true);
    expect(api.songV1).not.toHaveBeenCalled();
  });

  it('suppresses auto-download, missing lyric fetch, scrobble, and health probe when force offline is ON', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    setForceOffline(true);

    const track: Track = { id: 303, name: 'Song', artist: 'C', isLocal: false };
    triggerAutoDownloadOnPlay(track);
    fetchMissingLyric(track);
    const scrobbled = await handleTrackEndedScrobble(track, 180);
    const probed = await probeServer();

    expect(api.downloadSingle).not.toHaveBeenCalled();
    expect(api.songV1).not.toHaveBeenCalled();
    expect(api.scrobble).not.toHaveBeenCalled();
    expect(scrobbled).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(probed).toBe('online');
  });

  it('skips directly to next device-cached track during computeNextTrackOnSkip when force offline is ON', () => {
    cachedSongIdSet.add(502);
    const t0: Track = { id: 500, name: 'Uncached 0', artist: 'A' };
    const t1: Track = { id: 501, name: 'Uncached 1', artist: 'B' };
    const t2: Track = { id: 502, name: 'Cached 2', artist: 'C' };
    playerStore.setQueue([t0, t1, t2], 0);
    setForceOffline(true);

    const decision = computeNextTrackOnSkip(t0, 'not cached', 0, false);
    expect(decision.hasNext).toBe(true);
    expect(playerStore.qIndex).toBe(2);
  });

  it('sw.js handles SET_FORCE_OFFLINE and serves cached Range 206 even while navigator.onLine is true', async () => {
    const swPath = path.resolve(__dirname, '../../../src/main/resources/static/sw.js');
    const swSource = fs.readFileSync(swPath, 'utf-8');

    let fetchListener: ((event: any) => void) | null = null;
    let messageListener: ((event: any) => void) | null = null;
    const audioBlob = new Blob([new Uint8Array(1000)], { type: 'audio/mpeg' });
    const mockCache = {
      keys: vi.fn().mockResolvedValue([{ url: 'http://localhost:8080/v3/stream?id=77' }]),
      match: vi.fn().mockResolvedValue({
        status: 200,
        headers: new Headers({ 'Content-Type': 'audio/mpeg' }),
        blob: async () => audioBlob
      }),
      put: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(true)
    };
    const swGlobal: any = {
      location: new URL('http://localhost:8080'),
      navigator: { onLine: true },
      caches: {
        open: vi.fn().mockResolvedValue(mockCache),
        keys: vi.fn().mockResolvedValue([]),
        match: vi.fn().mockResolvedValue(null),
        delete: vi.fn().mockResolvedValue(true)
      },
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn() },
      addEventListener: vi.fn((type: string, cb: any) => {
        if (type === 'fetch') fetchListener = cb;
        if (type === 'message') messageListener = cb;
      }),
      Headers,
      Response,
      URL
    };
    swGlobal.self = swGlobal;

    const fn = new Function('self', 'caches', 'location', 'Headers', 'Response', 'URL', swSource);
    fn(swGlobal, swGlobal.caches, swGlobal.location, Headers, Response, URL);
    await Promise.resolve();
    await Promise.resolve();

    // Online + forceOffline=false -> bypass
    const rw1 = vi.fn();
    fetchListener!({
      request: { method: 'GET', url: 'http://localhost:8080/v3/stream?id=77', headers: new Headers({ Range: 'bytes=0-99' }) },
      respondWith: rw1
    });
    expect(rw1).not.toHaveBeenCalled();

    // Enable force offline via postMessage
    messageListener!({ data: { type: 'SET_FORCE_OFFLINE', enabled: true } });
    await Promise.resolve();
    await Promise.resolve();

    let captured: Promise<Response> | null = null;
    fetchListener!({
      request: { method: 'GET', url: 'http://localhost:8080/v3/stream?id=77', headers: new Headers({ Range: 'bytes=100-199' }) },
      respondWith: (p: Promise<Response>) => { captured = p; }
    });
    expect(captured).not.toBeNull();
    const res = await captured!;
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe('bytes 100-199/1000');
  });
});
