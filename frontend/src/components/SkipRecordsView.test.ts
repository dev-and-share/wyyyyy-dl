import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte';
import SkipRecordsView from './SkipRecordsView.svelte';
import { likeState } from '../lib/likeStore.svelte';
import { api } from '../lib/api';

vi.mock('../lib/api', () => ({
  api: {
    skipRecordList: vi.fn(),
    skipRecordDelete: vi.fn(),
    skipRecordClear: vi.fn(),
    like: vi.fn(),
    myPlaylist: vi.fn().mockResolvedValue({ code: '000000', data: { playlists: [] } }),
    localPlaylistList: vi.fn().mockResolvedValue({ code: '000000', data: [] }),
    localPlaylistRemoveTrack: vi.fn()
  }
}));

const sampleItems = [
  {
    trackKey: 'ne:1001',
    songId: '1001',
    songName: 'Frequently Skipped',
    artist: 'Artist A',
    album: 'Album A',
    skipCount: 5,
    lastSkipAtSec: 18,
    avgSkipAtSec: 15,
    lastDurationSec: 210,
    firstSkippedAt: Date.now() - 86_400_000,
    lastSkippedAt: Date.now() - 60_000
  },
  {
    trackKey: 'ne:1002',
    songId: '1002',
    songName: 'Occasionally Skipped',
    artist: 'Artist B',
    album: 'Album B',
    skipCount: 1,
    lastSkipAtSec: 25,
    avgSkipAtSec: 25,
    lastDurationSec: 190,
    firstSkippedAt: Date.now() - 3_600_000,
    lastSkippedAt: Date.now() - 3_600_000
  }
];

describe('SkipRecordsView', () => {
  beforeEach(() => {
    localStorage.clear();
    likeState.likedSet = new Set([1001]);
    likeState.likedExtSet = new Set();
    vi.clearAllMocks();
    vi.mocked(api.skipRecordList).mockResolvedValue({
      code: '000000',
      data: { items: sampleItems, total: 2, totalSkips: 6 }
    });
    vi.mocked(api.like).mockResolvedValue({ code: '000000' });
    vi.mocked(api.skipRecordDelete).mockResolvedValue({ code: '000000', data: { deleted: 1 } });
  });

  it('loads and renders skip records and supports liked-only filtering', async () => {
    const { getByTestId, queryByTestId } = render(SkipRecordsView, {
      onPlayQueue: vi.fn(),
      showToast: vi.fn()
    });

    await waitFor(() => {
      expect(getByTestId('skip-row-ne:1001')).toBeTruthy();
      expect(getByTestId('skip-row-ne:1002')).toBeTruthy();
    });

    await fireEvent.click(getByTestId('skip-filter-liked'));
    expect(getByTestId('skip-row-ne:1001')).toBeTruthy();
    expect(queryByTestId('skip-row-ne:1002')).toBeNull();
  });

  it('supports selecting all and batch unliking', async () => {
    const showToast = vi.fn();
    const { getByTestId } = render(SkipRecordsView, {
      onPlayQueue: vi.fn(),
      showToast
    });

    await waitFor(() => {
      expect(getByTestId('skip-row-ne:1001')).toBeTruthy();
    });

    await fireEvent.click(getByTestId('btn-skip-select-all'));
    await fireEvent.click(getByTestId('btn-batch-unlike'));

    await waitFor(() => {
      expect(api.like).toHaveBeenCalledWith(1001, false, 'Frequently Skipped', 'Artist A');
      expect(likeState.likedSet.has(1001)).toBe(false);
    });
  });
});
