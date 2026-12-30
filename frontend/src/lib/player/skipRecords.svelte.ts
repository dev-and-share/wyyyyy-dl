import { api } from '../api';
import type { Track } from '../types';
import { isSilentWavUrl } from './engines/sharedHelpers';
import { playerStore } from './playerStore.svelte';

export const SKIP_ENABLED_KEY = 'wyy_skip_record_enabled';
export const SKIP_MIN_SEC_KEY = 'wyy_skip_record_min_sec';
export const SKIP_PENDING_KEY = 'wyy_pending_skip_records';

export const DEFAULT_MIN_SKIP_SECONDS = 3;
export const MAX_SKIP_PROGRESS_RATIO = 0.85;
export const OUTRO_SAFE_MARGIN_SECONDS = 10;
const MAX_PENDING_QUEUE = 100;

export interface SkipRecordItem {
  id?: number;
  userEmail?: string;
  trackKey: string;
  songId: string;
  songName: string;
  artist: string;
  album?: string;
  coverUrl?: string;
  isLocal?: boolean;
  filePath?: string;
  sourcePlaylistId?: string;
  skipCount: number;
  lastSkipAtSec: number;
  avgSkipAtSec: number;
  lastDurationSec: number;
  firstSkippedAt: number;
  lastSkippedAt: number;
}

export interface SkipReportPayload {
  trackKey: string;
  songId: string;
  songName: string;
  artist: string;
  album: string;
  coverUrl: string;
  isLocal: boolean;
  filePath: string;
  sourcePlaylistId: string;
  skipAtSec: number;
  durationSec: number;
  skippedAt: number;
}

export const skipRecordsState = $state<{
  items: SkipRecordItem[];
  total: number;
  totalSkips: number;
  loading: boolean;
  loaded: boolean;
  enabled: boolean;
  minSkipSeconds: number;
}>({
  items: [],
  total: 0,
  totalSkips: 0,
  loading: false,
  loaded: false,
  enabled: loadInitialEnabled(),
  minSkipSeconds: loadInitialMinSec()
});

function loadInitialEnabled(): boolean {
  if (typeof localStorage === 'undefined') return true;
  return localStorage.getItem(SKIP_ENABLED_KEY) !== 'false';
}

function loadInitialMinSec(): number {
  if (typeof localStorage === 'undefined') return DEFAULT_MIN_SKIP_SECONDS;
  const raw = Number(localStorage.getItem(SKIP_MIN_SEC_KEY));
  if (Number.isFinite(raw) && raw >= 1 && raw <= 30) return Math.round(raw);
  return DEFAULT_MIN_SKIP_SECONDS;
}

export function setSkipRecordEnabled(enabled: boolean): void {
  skipRecordsState.enabled = enabled;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(SKIP_ENABLED_KEY, enabled ? 'true' : 'false');
    } catch {}
  }
}

export function setSkipMinSeconds(seconds: number): void {
  const safe = Math.max(1, Math.min(30, Math.round(Number(seconds) || DEFAULT_MIN_SKIP_SECONDS)));
  skipRecordsState.minSkipSeconds = safe;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(SKIP_MIN_SEC_KEY, String(safe));
    } catch {}
  }
}

export function buildCanonicalTrackKey(track: { id?: string | number | null; name?: string | null; artist?: string | null }): string {
  const idStr = track.id !== undefined && track.id !== null ? String(track.id).trim() : '';
  if (idStr && idStr !== '0' && idStr.toLowerCase() !== 'null' && idStr.toLowerCase() !== 'undefined') {
    if (/^\d+$/.test(idStr)) {
      return `ne:${idStr}`;
    }
    return `id:${idStr}`;
  }
  const name = (track.name || '').trim().toLowerCase();
  const artist = (track.artist || '').trim().toLowerCase();
  return `meta:${name}___${artist}`;
}

export function isNeteaseSkipItem(item: SkipRecordItem): boolean {
  const idStr = String(item.songId || '').trim();
  if (!idStr || idStr.startsWith('mf_') || idStr.startsWith('local_') || idStr.startsWith('/')) return false;
  return /^\d+$/.test(idStr) && Number(idStr) > 0;
}

export function skipItemToTrack(item: SkipRecordItem): Track {
  const isNetease = isNeteaseSkipItem(item);
  const track: Track = {
    id: isNetease ? Number(item.songId) : (item.songId || item.trackKey),
    name: item.songName,
    artist: item.artist || '',
    album: item.album || '',
    cover: item.coverUrl || undefined,
    isLocal: Boolean(item.isLocal),
    filePath: item.filePath || undefined
  };
  if (item.isLocal && item.filePath) {
    track.url = `/v3/history/stream?path=${encodeURIComponent(item.filePath)}`;
  }
  return track;
}

// Per-track-play-instance listening tracker (never triggers network/error skips).
let trackedKey = '';
let lastAudioTime = -1;
let actualListenedSec = 0;
let lastDurationSec = 0;
let recordedForCurrent = false;

export function resetSkipTracker(): void {
  trackedKey = '';
  lastAudioTime = -1;
  actualListenedSec = 0;
  lastDurationSec = 0;
  recordedForCurrent = false;
}

/**
 * Tracks real continuous audio progression for the active track.
 * Ignores silent WAV hold audio, paused states, errors, and buffering stalls.
 */
export function noteTrackPlaybackProgress(
  track: Track | null | undefined,
  currentTime: number,
  duration: number,
  audioEl?: HTMLAudioElement | null
): void {
  if (!track) return;
  if (audioEl && (audioEl.error || isSilentWavUrl(audioEl.src))) return;
  if (!Number.isFinite(currentTime) || currentTime < 0) return;

  const key = buildCanonicalTrackKey(track);
  if (key !== trackedKey) {
    trackedKey = key;
    lastAudioTime = currentTime;
    actualListenedSec = 0;
    lastDurationSec = Number.isFinite(duration) && duration > 0 ? duration : 0;
    recordedForCurrent = false;
    return;
  }

  if (Number.isFinite(duration) && duration > 0) {
    lastDurationSec = duration;
  }

  if (lastAudioTime >= 0) {
    const delta = currentTime - lastAudioTime;
    // Count only realistic continuous forward playback ticks (exclude manual seek jumps).
    if (delta > 0 && delta <= 2.5 && (!audioEl || !audioEl.paused)) {
      actualListenedSec += delta;
    }
  }
  lastAudioTime = currentTime;
}

export interface SkipDecision {
  shouldRecord: boolean;
  reason?: string;
  skipAtSec: number;
  durationSec: number;
}

export function evaluateManualSkip(
  track: Track | null | undefined,
  audioEl?: HTMLAudioElement | null,
  options?: {
    isLoading?: boolean;
    curTimeFallback?: number;
    durationFallback?: number;
  }
): SkipDecision {
  if (!skipRecordsState.enabled) {
    return { shouldRecord: false, reason: 'disabled', skipAtSec: 0, durationSec: 0 };
  }
  if (!track || (!track.name && !track.id)) {
    return { shouldRecord: false, reason: 'no_track', skipAtSec: 0, durationSec: 0 };
  }
  if (track.unplayable === true) {
    return { shouldRecord: false, reason: 'unplayable', skipAtSec: 0, durationSec: 0 };
  }
  if (track.freeTrial === true && !track.allowTrial) {
    return { shouldRecord: false, reason: 'trial', skipAtSec: 0, durationSec: 0 };
  }
  if (options?.isLoading) {
    return { shouldRecord: false, reason: 'loading', skipAtSec: 0, durationSec: 0 };
  }
  if (audioEl) {
    if (audioEl.error) {
      return { shouldRecord: false, reason: 'audio_error', skipAtSec: 0, durationSec: 0 };
    }
    if (isSilentWavUrl(audioEl.src)) {
      return { shouldRecord: false, reason: 'silent_hold', skipAtSec: 0, durationSec: 0 };
    }
  }

  const key = buildCanonicalTrackKey(track);
  if (key === trackedKey && recordedForCurrent) {
    return { shouldRecord: false, reason: 'duplicate', skipAtSec: 0, durationSec: 0 };
  }

  const minSec = skipRecordsState.minSkipSeconds;
  const listened = key === trackedKey ? actualListenedSec : 0;
  const rawPos = audioEl && Number.isFinite(audioEl.currentTime) && !isSilentWavUrl(audioEl.src)
    ? audioEl.currentTime
    : (options?.curTimeFallback ?? 0);
  const rawDur = audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0
    ? audioEl.duration
    : (lastDurationSec > 0 ? lastDurationSec : (options?.durationFallback ?? 0));

  // Must have actually played for a few seconds continuously (excludes network stalls / instant error skips).
  if (listened < minSec) {
    return { shouldRecord: false, reason: 'below_min_listened', skipAtSec: rawPos, durationSec: rawDur };
  }

  // Exclude skipping near the end of the track (user essentially finished listening).
  if (rawDur > 0) {
    if (rawPos / rawDur >= MAX_SKIP_PROGRESS_RATIO) {
      return { shouldRecord: false, reason: 'near_end_ratio', skipAtSec: rawPos, durationSec: rawDur };
    }
    if (rawDur > 30 && rawPos >= rawDur - OUTRO_SAFE_MARGIN_SECONDS) {
      return { shouldRecord: false, reason: 'near_end_outro', skipAtSec: rawPos, durationSec: rawDur };
    }
  }

  const skipAtSec = Math.max(0, Math.round(rawPos * 10) / 10);
  const durationSec = rawDur > 0 ? Math.round(rawDur * 10) / 10 : 0;
  return { shouldRecord: true, skipAtSec, durationSec };
}

function enqueuePendingReport(payload: SkipReportPayload): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(SKIP_PENDING_KEY);
    const list: SkipReportPayload[] = raw ? JSON.parse(raw) : [];
    const safeList = Array.isArray(list) ? list : [];
    safeList.push(payload);
    if (safeList.length > MAX_PENDING_QUEUE) {
      safeList.splice(0, safeList.length - MAX_PENDING_QUEUE);
    }
    localStorage.setItem(SKIP_PENDING_KEY, JSON.stringify(safeList));
  } catch {}
}

/**
 * Synchronously evaluates and asynchronously reports a manual skip.
 * Never awaits before returning so iOS audio user-gesture tokens stay intact.
 */
export function recordManualSkip(
  track: Track | null | undefined,
  audioEl?: HTMLAudioElement | null,
  playlistId?: string | number | null
): boolean {
  const decision = evaluateManualSkip(track, audioEl, {
    isLoading: playerStore.loading,
    curTimeFallback: playerStore.curTime,
    durationFallback: playerStore.duration
  });
  if (!decision.shouldRecord || !track) {
    resetSkipTracker();
    return false;
  }

  recordedForCurrent = true;
  const payload: SkipReportPayload = {
    trackKey: buildCanonicalTrackKey(track),
    songId: track.id !== undefined && track.id !== null ? String(track.id) : '',
    songName: (track.name || '').trim() || 'Unknown Track',
    artist: (track.artist || '').trim(),
    album: (track.album || '').trim(),
    coverUrl: (track.cover || '').trim(),
    isLocal: Boolean(track.isLocal),
    filePath: (track.filePath || '').trim(),
    sourcePlaylistId: playlistId != null ? String(playlistId).trim() : '',
    skipAtSec: decision.skipAtSec,
    durationSec: decision.durationSec,
    skippedAt: Date.now()
  };

  resetSkipTracker();

  void api.skipRecordReport(payload).then((res: any) => {
    if (res?.code !== '000000') {
      enqueuePendingReport(payload);
      return;
    }
    if (res.data) {
      upsertLocalItem(res.data);
    }
  }).catch(() => {
    enqueuePendingReport(payload);
  });

  return true;
}

function upsertLocalItem(updated: SkipRecordItem): void {
  const idx = skipRecordsState.items.findIndex((i) => i.trackKey === updated.trackKey);
  if (idx >= 0) {
    skipRecordsState.items[idx] = updated;
    skipRecordsState.totalSkips += 1;
  } else {
    skipRecordsState.items = [updated, ...skipRecordsState.items];
    skipRecordsState.total += 1;
    skipRecordsState.totalSkips += 1;
  }
}

export async function flushPendingSkipRecords(): Promise<number> {
  if (typeof localStorage === 'undefined') return 0;
  let list: SkipReportPayload[] = [];
  try {
    const raw = localStorage.getItem(SKIP_PENDING_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed) || parsed.length === 0) return 0;
    list = parsed;
  } catch {
    return 0;
  }

  const failed: SkipReportPayload[] = [];
  let sent = 0;
  for (const payload of list) {
    try {
      const res = await api.skipRecordReport(payload);
      if (res?.code === '000000') {
        sent++;
      } else {
        failed.push(payload);
      }
    } catch {
      failed.push(payload);
      break;
    }
  }

  try {
    if (failed.length > 0) {
      const untouched = list.slice(sent + failed.length);
      localStorage.setItem(SKIP_PENDING_KEY, JSON.stringify([...failed, ...untouched]));
    } else {
      localStorage.removeItem(SKIP_PENDING_KEY);
    }
  } catch {}

  if (sent > 0 && skipRecordsState.loaded) {
    void loadSkipRecords();
  }
  return sent;
}

export async function loadSkipRecords(params?: { keyword?: string; minCount?: number; sort?: string; limit?: number }): Promise<SkipRecordItem[]> {
  skipRecordsState.loading = true;
  try {
    const res = await api.skipRecordList({ limit: 500, ...params });
    if (res?.code === '000000' && res.data) {
      const items = Array.isArray(res.data.items) ? res.data.items : [];
      skipRecordsState.items = items;
      skipRecordsState.total = typeof res.data.total === 'number' ? res.data.total : items.length;
      skipRecordsState.totalSkips = typeof res.data.totalSkips === 'number'
        ? res.data.totalSkips
        : items.reduce((acc: number, it: SkipRecordItem) => acc + (it.skipCount || 0), 0);
      skipRecordsState.loaded = true;
      return items;
    }
  } catch {
    // Keep existing items in UI if network temporarily fails
  } finally {
    skipRecordsState.loading = false;
  }
  return skipRecordsState.items;
}

export async function deleteSkipRecords(trackKeys: string[]): Promise<boolean> {
  if (!trackKeys.length) return false;
  try {
    const res = await api.skipRecordDelete(trackKeys);
    if (res?.code === '000000') {
      const keySet = new Set(trackKeys);
      skipRecordsState.items = skipRecordsState.items.filter((i) => !keySet.has(i.trackKey));
      skipRecordsState.total = skipRecordsState.items.length;
      skipRecordsState.totalSkips = skipRecordsState.items.reduce((acc, it) => acc + (it.skipCount || 0), 0);
      return true;
    }
  } catch {}
  return false;
}

export async function clearSkipRecords(): Promise<boolean> {
  try {
    const res = await api.skipRecordClear();
    if (res?.code === '000000') {
      skipRecordsState.items = [];
      skipRecordsState.total = 0;
      skipRecordsState.totalSkips = 0;
      return true;
    }
  } catch {}
  return false;
}

/**
 * Helper used only in unit tests to inspect tracker state cleanly.
 */
export function _getSkipTrackerSnapshot() {
  return { trackedKey, lastAudioTime, actualListenedSec, lastDurationSec, recordedForCurrent };
}
