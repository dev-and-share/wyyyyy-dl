import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  buildCanonicalTrackKey,
  evaluateManualSkip,
  noteTrackPlaybackProgress,
  recordManualSkip,
  resetSkipTracker,
  setSkipMinSeconds,
  setSkipRecordEnabled,
  skipRecordsState,
  flushPendingSkipRecords,
  SKIP_PENDING_KEY
} from './skipRecords.svelte';
import { batchUnlikeSkipItems } from './skipBatchActions';
import { likeState } from '../likeStore.svelte';
import { api } from '../api';

vi.mock('../api', () => ({
  api: {
    skipRecordReport: vi.fn(),
    skipRecordList: vi.fn(),
    skipRecordDelete: vi.fn(),
    skipRecordClear: vi.fn(),
    like: vi.fn(),
    localPlaylistRemoveTrack: vi.fn(),
    playlistAdd: vi.fn(),
    playlistRemove: vi.fn()
  }
}));

function makeAudio(opts: { currentTime?: number; duration?: number; paused?: boolean; error?: any; src?: string } = {}) {
  return {
    currentTime: opts.currentTime ?? 0,
    duration: opts.duration ?? 200,
    paused: opts.paused ?? false,
    error: opts.error ?? null,
    src: opts.src ?? 'http://localhost/v3/stream?id=101'
  } as unknown as HTMLAudioElement;
}

describe('skipRecords tracking logic', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSkipTracker();
    setSkipRecordEnabled(true);
    setSkipMinSeconds(3);
    skipRecordsState.items = [];
    skipRecordsState.total = 0;
    skipRecordsState.totalSkips = 0;
    likeState.likedSet = new Set();
    likeState.likedExtSet = new Set();
    vi.clearAllMocks();
  });

  it('builds canonical track keys for NetEase, plugin, and fallback tracks', () => {
    expect(buildCanonicalTrackKey({ id: 12345, name: 'A', artist: 'B' })).toBe('ne:12345');
    expect(buildCanonicalTrackKey({ id: 'mf_kugou_99', name: 'A', artist: 'B' })).toBe('id:mf_kugou_99');
    expect(buildCanonicalTrackKey({ id: '', name: 'My Song', artist: 'Singer' })).toBe('meta:my song___singer');
  });

  it('records manual skip only after minimum continuous playback seconds', () => {
    const track = { id: 101, name: 'Track One', artist: 'Artist' };
    const audio = makeAudio({ currentTime: 0, duration: 200 });

    // Too early (only 1.5s played)
    noteTrackPlaybackProgress(track, 0, 200, audio);
    audio.currentTime = 1.5;
    noteTrackPlaybackProgress(track, 1.5, 200, audio);
    expect(evaluateManualSkip(track, audio).shouldRecord).toBe(false);

    // Crosses 3s threshold
    audio.currentTime = 3.5;
    noteTrackPlaybackProgress(track, 3.5, 200, audio);
    const okDecision = evaluateManualSkip(track, audio);
    expect(okDecision.shouldRecord).toBe(true);
    expect(okDecision.skipAtSec).toBe(3.5);
  });

  it('does NOT count seek-bar jump without actually listening', () => {
    const track = { id: 102, name: 'Seeked Track', artist: 'Artist' };
    const audio = makeAudio({ currentTime: 0, duration: 200 });

    noteTrackPlaybackProgress(track, 0, 200, audio);
    // Jump directly to 90s (delta > 2.5s) -> ignored by continuous listening tracker
    audio.currentTime = 90;
    noteTrackPlaybackProgress(track, 90, 200, audio);

    expect(evaluateManualSkip(track, audio).shouldRecord).toBe(false);
  });

  it('ignores audio errors, loading states, unplayable, trial clips, and near-end skips', () => {
    const track = { id: 103, name: 'Track', artist: 'Artist' };
    const audio = makeAudio({ currentTime: 0, duration: 100 });
    for (let t = 0; t <= 10; t += 2) {
      audio.currentTime = t;
      noteTrackPlaybackProgress(track, t, 100, audio);
    }

    expect(evaluateManualSkip(track, makeAudio({ currentTime: 10, duration: 100, error: { code: 2 } })).shouldRecord).toBe(false);
    expect(evaluateManualSkip(track, audio, { isLoading: true }).shouldRecord).toBe(false);
    expect(evaluateManualSkip({ ...track, unplayable: true }, audio).shouldRecord).toBe(false);
    expect(evaluateManualSkip({ ...track, freeTrial: true }, audio).shouldRecord).toBe(false);
    // Near end (>= 85% / within last 10s)
    const nearEndAudio = makeAudio({ currentTime: 92, duration: 100 });
    expect(evaluateManualSkip(track, nearEndAudio).shouldRecord).toBe(false);
  });

  it('reports valid manual skip to backend API and queues offline on failure', async () => {
    const track = { id: 555, name: 'Skipped Song', artist: 'Singer' };
    const audio = makeAudio({ currentTime: 0, duration: 200 });
    for (let t = 0; t <= 6; t += 2) {
      audio.currentTime = t;
      noteTrackPlaybackProgress(track, t, 200, audio);
    }

    vi.mocked(api.skipRecordReport).mockRejectedValueOnce(new Error('offline'));
    const recorded = recordManualSkip(track, audio, '777');
    expect(recorded).toBe(true);
    await new Promise((r) => setTimeout(r, 10));

    const pendingRaw = localStorage.getItem(SKIP_PENDING_KEY);
    expect(pendingRaw).toBeTruthy();
    expect(JSON.parse(pendingRaw!)[0].songId).toBe('555');

    // Flush succeeds when server is back online
    vi.mocked(api.skipRecordReport).mockResolvedValueOnce({ code: '000000', data: { trackKey: 'ne:555', skipCount: 1 } });
    const flushed = await flushPendingSkipRecords();
    expect(flushed).toBe(1);
    expect(localStorage.getItem(SKIP_PENDING_KEY)).toBeNull();
  });

  it('batch unlikes both NetEase and local favorite tracks', async () => {
    likeState.likedSet = new Set([101]);
    likeState.likedExtSet = new Set(['mf_abc']);
    vi.mocked(api.like).mockResolvedValue({ code: '000000' });
    vi.mocked(api.localPlaylistRemoveTrack).mockResolvedValue({ code: '000000' });

    const res = await batchUnlikeSkipItems([
      {
        trackKey: 'ne:101', songId: '101', songName: 'Cloud Song', artist: 'A',
        skipCount: 3, lastSkipAtSec: 12, avgSkipAtSec: 10, lastDurationSec: 200, firstSkippedAt: 1, lastSkippedAt: 2
      },
      {
        trackKey: 'id:mf_abc', songId: 'mf_abc', songName: 'Plugin Song', artist: 'B', isLocal: true,
        skipCount: 2, lastSkipAtSec: 8, avgSkipAtSec: 8, lastDurationSec: 180, firstSkippedAt: 1, lastSkippedAt: 2
      }
    ]);

    expect(res.removed).toBe(2);
    expect(likeState.likedSet.has(101)).toBe(false);
    expect(likeState.likedExtSet.has('mf_abc')).toBe(false);
  });
});
