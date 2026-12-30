// 统一封装 Axios 兼容契约，返回 {code,msg,data} (全面基于 /v3/ RESTful 规范)
import { noteApiSuccess, noteApiNetworkFailure } from './serverStatus.svelte';

async function req(path: string, opts: RequestInit = {}) {
  let r: Response;
  try {
    r = await fetch(path, {
      ...opts,
      headers: { ...(opts.headers || {}), 'Content-Type': 'application/x-www-form-urlencoded' }
    });
  } catch (e) {
    // 🌐 网络层失败（服务未启动/断网/代理拒绝）：立即标记后端离线并触发断线重连轮询
    noteApiNetworkFailure();
    throw e;
  }
  // 后端所有接口均返回统一 JSON 结构；解析失败说明响应来自代理错误页或非 JSON 服务，同样视为后端失联
  let invalidJson = false;
  const j = await r.json().catch(() => {
    invalidJson = true;
    return { code: '999999', msg: 'invalid json' };
  });
  if (invalidJson) noteApiNetworkFailure();
  else noteApiSuccess();
  return j;
}

async function get(path: string) {
  try {
    const r = await fetch(path);
    const j = await r.json();
    noteApiSuccess();
    return j;
  } catch (e) {
    noteApiNetworkFailure();
    throw e;
  }
}

export function postForm(path: string, params: Record<string, string>) {
  return req(path, { method: 'POST', body: new URLSearchParams(params).toString() });
}

export async function postJson(path: string, body: any) {
  let r: Response;
  try {
    r = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  } catch (e) {
    noteApiNetworkFailure();
    throw e;
  }
  let invalidJson = false;
  const j = await r.json().catch(() => {
    invalidJson = true;
    return { code: '999999', msg: 'invalid json' };
  });
  if (invalidJson) noteApiNetworkFailure();
  else noteApiSuccess();
  return j;
}

export const api = {
  // 🔐 认证与状态
  loginStatus: () => get('/v3/auth/status'),
  qrStatus: (unikey: string) => get(`/v3/auth/qr/status?unikey=${encodeURIComponent(unikey)}`),
  setCookie: (c: string) => postForm('/v3/cookie', { cookie: c }),
  userProfile: () => get('/v3/user/profile'),

  // 🎵 核心解析
  songV1: (id: string, level: string, name?: string, artist?: string) =>
    postForm('/v3/song', { id, level, type: 'json', ...(name ? { name } : {}), ...(artist ? { artist } : {}) }),
  songLyricCandidates: (params: { id?: string | number; name?: string; artist?: string; durationMs?: number }) => {
    const qs = new URLSearchParams();
    if (params.id !== undefined && params.id !== null && String(params.id) !== '') qs.set('id', String(params.id));
    if (params.name) qs.set('name', params.name);
    if (params.artist) qs.set('artist', params.artist);
    if (params.durationMs && params.durationMs > 0) qs.set('durationMs', String(Math.round(params.durationMs)));
    return get(`/v3/song/lyric/candidates?${qs.toString()}`);
  },
  songLyricSelect: (payload: { songId?: number | string; name?: string; artist?: string; action: 'select' | 'clear'; lyric?: string; tlyric?: string; source?: string }) =>
    postJson('/v3/song/lyric/select', payload),
  songStats: (id: string | number) => get(`/v3/song/stats?id=${encodeURIComponent(id)}`),
  songComments: (id: string | number, offset = 0, limit = 20) => get(`/v3/song/comments?id=${encodeURIComponent(id)}&offset=${offset}&limit=${limit}`),
  playlist: (id: string) => postForm('/v3/playlist', { id }),
  album: (id: string) => postForm('/v3/album', { id }),
  artist: (id: string) => get(`/v3/artist?id=${encodeURIComponent(id)}`),
  search: (keywords: string, type: string, limit: string) => postForm('/v3/search', { keywords, type, limit }),
  myPlaylist: () => postForm('/v3/my_playlists', {}),
  recommendSongs: () => get('/v3/recommend/songs'),
  scrobble: (songId: string | number, sourceId?: string | number | null, time?: number) =>
    postJson('/v3/scrobble', { songId: Number(songId), sourceId: sourceId ? Number(sourceId) : undefined, time: time ? Number(time) : undefined }),

  // ❤️ 红心与歌单操作
  likeList: () => get('/v3/like/list'),
  like: (id: number, like: boolean, name?: string, artist?: string) => postForm('/v3/like', { id: String(id), like: String(like), name: name || '', artist: artist || '' }),
  playlistCreate: (name: string, isPrivate: boolean) => postForm('/v3/playlist/create', { name, isPrivate: String(isPrivate) }),
  playlistFork: (name: string, isPrivate: boolean, trackIds: string) => postForm('/v3/playlist/fork', { name, isPrivate: String(isPrivate), trackIds }),
  playlistSubscribe: (id: string, subscribe: boolean) => postForm('/v3/playlist/subscribe', { id, subscribe: String(subscribe) }),
  playlistDelete: (id: string) => postForm('/v3/playlist/delete', { id }),
  playlistAdd: (pid: string, ids: string) => postForm('/v3/playlist/tracks/add', { playlistId: pid, trackIds: ids }),
  playlistRemove: (pid: string, ids: string) => postForm('/v3/playlist/tracks/remove', { playlistId: pid, trackIds: ids }),

  // 📥 下载调度
  setRepeat: (v: boolean) => get(`/v3/download/setRepeat?repeat=${v}`),
  getRepeat: () => get('/v3/download/getRepeat'),
  downloadSingle: (id: string, force = false) => get(`/v3/download/single?id=${encodeURIComponent(id)}${force ? '&force=true' : ''}`),
  forceDownloadSingle: (id: string) => req(`/v3/download/force?id=${encodeURIComponent(id)}`, { method: 'POST' }),
  downloadPlaylist: (id: string) => get(`/v3/download/playlist?id=${encodeURIComponent(id)}`),
  downloadAlbum: (id: string) => get(`/v3/download/album?id=${encodeURIComponent(id)}`),
  tasks: () => get('/v3/download/tasks'),
  tasksClear: () => req('/v3/download/tasks/clear', { method: 'POST' }),

  // 📜 本地历史管理
  historyList: (kw: string, page: number, pageSize = 10) => get(`/v3/history/list?keyword=${encodeURIComponent(kw)}&page=${page}&pageSize=${pageSize}`),
  historyIds: () => get('/v3/history/ids'),
  historyBatchDetail: (payload: { historyIds?: number[]; songIds?: number[] }) => postJson('/v3/history/batch_detail', payload),
  historyStats: () => get('/v3/history/stats'),
  historyScan: () => req('/v3/history/scan', { method: 'POST' }),
  historyScanExternal: () => req('/v3/history/scan_external', { method: 'POST' }),
  historyImportUntracked: () => req('/v3/history/importUntracked', { method: 'POST' }),
  historyMissing: () => get('/v3/history/missing'),
  historyCleanMissing: () => req('/v3/history/cleanMissing', { method: 'POST' }),
  historyNonMp3: () => get('/v3/history/non_mp3'),
  historyCleanNonMp3: () => req('/v3/history/cleanNonMp3', { method: 'POST' }),
  historyDelete: (id: number | string) => req(`/v3/history/delete?id=${encodeURIComponent(id)}`, { method: 'DELETE' }),
  deleteSongFile: (id?: number | string, name?: string, artist?: string) => {
    const q = new URLSearchParams();
    if (id) q.set('id', String(id));
    if (name) q.set('name', name);
    if (artist) q.set('artist', artist);
    return req(`/v3/history/file?${q.toString()}`, { method: 'DELETE' });
  },

  // 📁 本地目录浏览器
  folderRoots: () => get('/v3/folder/roots'),
  folderBrowse: (p: string) => get(`/v3/folder/browse?path=${encodeURIComponent(p)}`),
  folderTracks: (p: string, rec: boolean) => get(`/v3/folder/tracks?path=${encodeURIComponent(p)}&recursive=${rec}`),

  // 🎯 系统文件定位
  reveal: (params: { id?: string | number; name?: string; artist?: string; path?: string; taskId?: string | number }) => {
    const q = new URLSearchParams();
    if (params.id) q.set('id', String(params.id));
    if (params.name) q.set('name', params.name);
    if (params.artist) q.set('artist', params.artist);
    if (params.path) q.set('path', params.path);
    if (params.taskId) q.set('taskId', String(params.taskId));
    return get(`/v3/reveal?${q.toString()}`);
  },

  // 📁 本地专属自建歌单 (Local Playlists - SQLite 隔离，零污染云端)
  localPlaylistList: () => get('/v3/local-playlist/list'),
  localPlaylistCreate: (name: string, coverUrl?: string) => postJson('/v3/local-playlist/create', { name, coverUrl }),
  localPlaylistDelete: (id: string) => postForm('/v3/local-playlist/delete', { id }),
  localPlaylistAddTrack: (playlistId: string, track: { historyId?: number; name: string; artist: string; filePath?: string; coverUrl?: string }) =>
    postJson('/v3/local-playlist/tracks/add', { playlistId, ...track }),
  localPlaylistRemoveTrack: (playlistId: string, trackId?: number | string, songName?: string, artist?: string) => {
    const form: Record<string, string> = { playlistId };
    if (trackId !== undefined && trackId !== null && String(trackId).trim() !== '' && String(trackId) !== 'NaN') {
      form.trackId = String(trackId);
    }
    if (songName) form.songName = songName;
    if (artist) form.artist = artist;
    return postForm('/v3/local-playlist/tracks/remove', form);
  },
  localPlaylistDetail: (id: string) => get(`/v3/local-playlist/detail?id=${encodeURIComponent(id)}`),

  // 🧩 自定义/插件音源落盘下载
  downloadCustom: (track: {
    id?: string | number;
    name: string;
    artist?: string;
    album?: string;
    url: string;
    coverUrl?: string;
    lyric?: string;
    source?: string;
    headers?: Record<string, string>;
  }) => postJson('/v3/download/custom', track),

  // 🇨🇳 国内跨区解析代理 (解锁海外版权)
  getGeoProxyConfig: () => get('/v3/geo-proxy/config'),
  updateGeoProxyConfig: (config: any) => postJson('/v3/geo-proxy/config', config),
  testGeoProxy: (proxyUrl?: string) => postJson('/v3/geo-proxy/test', { proxyUrl }),
  refreshGeoProxyPool: () => postJson('/v3/geo-proxy/refresh', {}),

  // 🩺 播放器运行诊断上报与查询
  submitPlaybackDebugReport: (report: any) => postJson('/v3/debug/playback', report),
  listPlaybackDebugReports: (limit = 50) => get(`/v3/debug/playback?limit=${encodeURIComponent(String(limit))}`),
  clearPlaybackDebugReports: () => req('/v3/debug/playback', { method: 'DELETE' }),

  // ⏭️ 跳过音乐记录 (Manual Skip Records)
  skipRecordReport: (payload: {
    trackKey?: string;
    songId?: string;
    songName: string;
    artist?: string;
    album?: string;
    coverUrl?: string;
    isLocal?: boolean;
    filePath?: string;
    sourcePlaylistId?: string;
    skipAtSec?: number;
    durationSec?: number;
    skippedAt?: number;
  }) => postJson('/v3/skip-records/report', payload),
  skipRecordList: (params?: { keyword?: string; minCount?: number; sort?: string; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.keyword) q.set('keyword', params.keyword);
    if (params?.minCount && params.minCount > 1) q.set('minCount', String(params.minCount));
    if (params?.sort) q.set('sort', params.sort);
    if (params?.limit) q.set('limit', String(params.limit));
    const qs = q.toString();
    return get(`/v3/skip-records/list${qs ? `?${qs}` : ''}`);
  },
  skipRecordDelete: (trackKeys: string[]) => postJson('/v3/skip-records/delete', { trackKeys }),
  skipRecordClear: () => postJson('/v3/skip-records/clear', {})
};
