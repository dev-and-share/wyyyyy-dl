import { render, fireEvent, waitFor } from '@testing-library/svelte';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import ServerOfflineBanner from './ServerOfflineBanner.svelte';
import { serverStatus } from '../lib/serverStatus.svelte';
import { setForceOffline } from '../lib/forceOffline.svelte';
import { cachedSongIdSet } from '../lib/library/pwaCache.svelte';
import * as cacheHelper from '../lib/library/browserCacheHelper';

describe('ServerOfflineBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serverStatus.status = 'unknown';
    serverStatus.reason = 'server-unreachable';
    cachedSongIdSet.clear();
  });

  afterEach(() => {
    serverStatus.status = 'unknown';
    setForceOffline(false);
    cachedSongIdSet.clear();
    vi.restoreAllMocks();
  });

  it('does not render alert banner when server is not offline', () => {
    serverStatus.status = 'online';
    const { queryByRole } = render(ServerOfflineBanner);
    expect(queryByRole('alert')).toBeNull();
  });

  it('shows retry button without play-offline shortcut when no offline tracks are cached', () => {
    serverStatus.status = 'offline';
    const { getByRole, queryByTestId } = render(ServerOfflineBanner, {
      props: { onPlayQueue: vi.fn() }
    });
    expect(getByRole('alert')).toBeTruthy();
    expect(queryByTestId('play-offline-shortcut')).toBeNull();
  });

  it('shows play-offline shortcut when cached tracks exist and enqueues them on click', async () => {
    serverStatus.status = 'offline';
    cachedSongIdSet.add(101);
    const onPlayQueue = vi.fn();
    vi.spyOn(cacheHelper, 'scanBrowserCache').mockResolvedValue({
      list: [
        {
          key: 'song_101',
          id: '101',
          urls: ['/v3/stream?id=101'],
          relUrls: ['/v3/stream?id=101'],
          relUrl: '/v3/stream?id=101',
          name: '夜曲',
          artist: '周杰伦',
          size: 4000000,
          time: 1000,
          playCount: 3
        }
      ],
      totalBytes: 4000000
    });

    const { getByTestId } = render(ServerOfflineBanner, {
      props: { onPlayQueue }
    });

    const btn = getByTestId('play-offline-shortcut');
    await fireEvent.click(btn);

    await waitFor(() => {
      expect(onPlayQueue).toHaveBeenCalledTimes(1);
    });
    const [tracks, opts] = onPlayQueue.mock.calls[0];
    expect(tracks).toHaveLength(1);
    expect(tracks[0].id).toBe('101');
    expect(tracks[0].isLocal).toBe(true);
    expect(opts).toEqual({ startIndex: 0, forceReplace: true });
  });

  it('renders force offline banner even when server is online and disables it on click', async () => {
    serverStatus.status = 'online';
    setForceOffline(true);

    const { getByTestId, queryByTestId } = render(ServerOfflineBanner, {
      props: { onPlayQueue: vi.fn() }
    });
    expect(getByTestId('force-offline-banner')).toBeTruthy();

    await fireEvent.click(getByTestId('btn-disable-force-offline'));
    expect(queryByTestId('force-offline-banner')).toBeNull();
  });
});
