import type { Track } from '../types';
import { getTrackSourceStatus } from './trackStatus.svelte';
import { savePlayerStateToStorage, loadPlayerStateFromStorage } from './playerStorage';
import { shuffleArray, PlaylistManager } from 'pwa-audio-player';

export { shuffleArray };

export type PlayMode = 'list' | 'single' | 'shuffle';

export interface SetQueueOptions {
  startIndex?: number;
  playlistId?: string | number | null;
  isExplicitTrack?: boolean;
  forceReplace?: boolean;
}

/**
 * 校验两首歌曲是否指代同一曲目实体
 */
export function isSameTrackEntity(a: Track | null | undefined, b: Track | null | undefined): boolean {
  if (!a || !b) return false;
  if (a.id && b.id && String(a.id) === String(b.id)) return true;
  if (a.filePath && b.filePath && a.filePath === b.filePath) return true;
  if (a.name && b.name && a.name === b.name && a.artist === b.artist) return true;
  return false;
}

/**
 * 💽 Svelte 5 Runes 全局单体播放器状态机
 * 践行 WYSIWYG（所见即所得）架构：
 * 1. 点击随机即洗牌重排列表，当前曲目置顶（第 0 项），列表一目了然；
 * 2. 之后的切歌永远按列表真实顺序执行，AirPods 三击严格回退上一首；
 * 3. 预加载目标与切歌状态机严格对齐，100% 确定命中。
 */
export class PlayerStore {
  queue = $state<Track[]>([]);
  qIndex = $state<number>(0);
  playMode = $state<PlayMode>('list');
  curTime = $state<number>(0);
  duration = $state<number>(0);
  playing = $state<boolean>(false);
  loading = $state<boolean>(false);
  vol = $state<number>(0.85);
  autoSkipTrial = $state<boolean>(true);
  serverOnly = $state<boolean>(false);
  offlineOnly = $state<boolean>(false);
  playlistId = $state<string | number | null>(null);

  // 派生：当前正在播放的曲目
  activeTrack = $derived.by<Track | null>(() => {
    if (this.queue.length === 0) return null;
    return this.queue[this.qIndex] || null;
  });

  constructor() {
    if (typeof localStorage !== 'undefined') {
      const savedVol = Number(localStorage.getItem('wyy_player_vol'));
      if (!isNaN(savedVol) && savedVol > 0 && savedVol <= 1) {
        this.vol = savedVol;
      }
    }
  }

  /**
   * 校验曲目是否满足当前模式要求（服务器/离线/试听策略）
   */
  isValidTrack(track: Track | null | undefined): boolean {
    if (!track) return false;
    if (track.unplayable === true) return false;
    const status = getTrackSourceStatus(track.id, track.isLocal);
    if (this.offlineOnly && !status.isPhone) return false;
    if (this.serverOnly && !status.isServer) return false;
    // 🛡️ 本地文件永远是完整音频，无需作为截断试听曲跳过
    if (this.autoSkipTrial && !status.isLocal && track.freeTrial === true) return false;
    return true;
  }

  /**
   * 🎲 WYSIWYG 洗牌算法：
   * 将当前正在播放的歌曲置于首位（index 0），其余曲目乱序重排，列表实时刷新呈现。
   * @returns 洗牌后的新队列
   */
  shuffleQueue(): Track[] {
    if (this.queue.length <= 1) return this.queue;

    const cur = this.queue[this.qIndex] || this.queue[0];
    const others = this.queue.filter((_, i) => i !== this.qIndex);
    const shuffledOthers = shuffleArray(others);

    this.queue = [cur, ...shuffledOthers];
    this.qIndex = 0;
    this.save();
    return this.queue;
  }

  /**
   * 🛡️ 方案 2 兜底：获取队列中下一首本地/电脑已落盘的曲目索引（跳过未下载在线曲目）
   */
  getNextLocalTrackIndex(): number {
    if (this.queue.length === 0) return -1;
    let attempts = 0;
    let nextIdx = this.qIndex;
    while (attempts < this.queue.length) {
      nextIdx = (nextIdx + 1) % this.queue.length;
      attempts++;
      const t = this.queue[nextIdx];
      if (t && t.unplayable !== true) {
        const status = getTrackSourceStatus(t.id, t.isLocal);
        if (status.isLocal) return nextIdx;
      }
    }
    return -1;
  }

  /**
   * 🌐 后端服务器离线时，获取队列中下一首「浏览器离线缓存」曲目索引
   * （仅认 isPhone 浏览器缓存，跳过一切依赖后端进程的曲目，避免无限跳歌空转）
   */
  getNextOfflineCachedTrackIndex(): number {
    if (this.queue.length === 0) return -1;
    let attempts = 0;
    let nextIdx = this.qIndex;
    while (attempts < this.queue.length) {
      nextIdx = (nextIdx + 1) % this.queue.length;
      attempts++;
      const t = this.queue[nextIdx];
      if (t && t.unplayable !== true) {
        const status = getTrackSourceStatus(t.id, t.isLocal);
        if (status.isPhone) return nextIdx;
      }
    }
    return -1;
  }

  /**
   * 获取确定性的下一首曲目索引
   */
  getNextTrackIndex(): number {
    if (this.queue.length === 0) return -1;
    if (this.playMode === 'single' && this.isValidTrack(this.queue[this.qIndex])) {
      return this.qIndex;
    }

    let attempts = 0;
    let nextIdx = this.qIndex;
    while (attempts < this.queue.length) {
      nextIdx = (nextIdx + 1) % this.queue.length;
      attempts++;
      if (this.isValidTrack(this.queue[nextIdx])) return nextIdx;
    }

    return -1;
  }

  /**
   * 获取确定性的上一首曲目索引（AirPods 三击 / 锁屏回退）
   */
  getPrevTrackIndex(): number {
    if (this.queue.length === 0) return -1;
    if (this.playMode === 'single' && this.isValidTrack(this.queue[this.qIndex])) {
      return this.qIndex;
    }

    let attempts = 0;
    let prevIdx = this.qIndex;
    while (attempts < this.queue.length) {
      prevIdx = (prevIdx - 1 + this.queue.length) % this.queue.length;
      attempts++;
      if (this.isValidTrack(this.queue[prevIdx])) return prevIdx;
    }

    return -1;
  }

  /**
   * 获取确定性的下一首 Track 对象（供预加载与切歌无缝复用）
   */
  getNextTrack(): Track | null {
    const idx = this.getNextTrackIndex();
    return idx >= 0 ? this.queue[idx] : null;
  }

  /**
   * 获取确定性的上一首 Track 对象
   */
  getPrevTrack(): Track | null {
    const idx = this.getPrevTrackIndex();
    return idx >= 0 ? this.queue[idx] : null;
  }

  /**
   * 指针前进至下一首
   */
  stepNext(): number {
    const nextIdx = this.getNextTrackIndex();
    if (nextIdx >= 0) {
      this.qIndex = nextIdx;
      this.curTime = 0;
      this.save();
    }
    return this.qIndex;
  }

  /**
   * 指针后退至上一首
   */
  stepPrev(): number {
    const prevIdx = this.getPrevTrackIndex();
    if (prevIdx >= 0) {
      this.qIndex = prevIdx;
      this.curTime = 0;
      this.save();
    }
    return this.qIndex;
  }

  /**
   * 切换播放/暂停状态
   */
  togglePlay(): boolean {
    this.playing = !this.playing;
    return this.playing;
  }

  /**
   * 切换播放模式 (list -> single -> shuffle[即时洗牌] -> list)
   */
  togglePlayMode(): PlayMode {
    if (this.playMode === 'list') {
      this.playMode = 'single';
    } else if (this.playMode === 'single') {
      this.playMode = 'shuffle';
      this.shuffleQueue();
    } else {
      this.playMode = 'list';
    }
    this.save();
    return this.playMode;
  }

  /**
   * 批量或单曲重设播放队列
   * 智能处理当前播放模式（WYSIWYG 架构）：
   * 1. 单曲播放且当前队列有歌曲时：
   *    - 若歌曲已在当前队列，不切歌单，直接精准定位索引，无缝起播；
   *    - 若歌曲不在当前队列：
   *      - 正在播放中：插入到当前曲目后一位 (qIndex + 1)，立即播放插播曲，播完后继续播放原歌单后续曲目；
   *      - 未在播放中：插入到首位 (index 0)，立即播放，播完后顺延播放原歌单；
   * 2. 若当前处于 shuffle 模式且为整单播放，整单洗牌，打乱后的首首立即起播；
   * 3. 若当前处于 shuffle 模式且指定了单曲，目标歌曲置顶为第 0 项，其余曲目洗牌排后；
   * 4. 顺序或单曲循环模式下保持原始顺序。
   */
  setQueue(
    tracks: Track[],
    optionsOrIndex: number | SetQueueOptions = 0,
    maybePlaylistId?: string | number | null
  ) {
    if (!tracks || tracks.length === 0) return;

    let startIndex = 0;
    let playlistId: string | number | null = null;
    let isExplicitTrack = false;
    let forceReplace = false;

    if (typeof optionsOrIndex === 'number') {
      startIndex = optionsOrIndex;
      if (maybePlaylistId !== undefined) {
        playlistId = maybePlaylistId;
      }
    } else if (optionsOrIndex && typeof optionsOrIndex === 'object') {
      startIndex = optionsOrIndex.startIndex ?? 0;
      playlistId = optionsOrIndex.playlistId ?? null;
      isExplicitTrack = Boolean(optionsOrIndex.isExplicitTrack);
      forceReplace = Boolean(optionsOrIndex.forceReplace);
    }

    // 🎯 核心场景：播放单首歌（tracks.length === 1）且当前已有队列，且未显式要求强制替换
    if (tracks.length === 1 && this.queue.length > 0 && !forceReplace) {
      const target = tracks[0];
      const existingIndex = this.queue.findIndex((t) => isSameTrackEntity(t, target));

      if (existingIndex !== -1) {
        // 场景 1：如果歌在歌单里面，不切歌单，直接定位并更新可能有变动的信息（如 isLocal、url），重置不可播标记允许重试
        this.queue[existingIndex] = { ...this.queue[existingIndex], ...target, unplayable: false };
        this.qIndex = existingIndex;
        this.curTime = 0;
        this.save();
        return;
      }

      // 场景 2：歌不在歌单里面，append 到当前正在播放的歌单
      const cleanTarget = { ...target, unplayable: false };
      if (this.playing && this.activeTrack) {
        // 场景 2.1：当前正在播放，插入到当前曲目的后一位，跳过当前歌立即播放插播曲，播完继续播原歌单剩下歌曲
        const insertIndex = this.qIndex + 1;
        this.queue.splice(insertIndex, 0, cleanTarget);
        this.qIndex = insertIndex;
      } else {
        // 场景 2.2：没有处于播放状态，插入到第一位，开始播放，形成播完后继续播放后面歌单的效果
        this.queue = [cleanTarget, ...this.queue];
        this.qIndex = 0;
      }

      this.curTime = 0;
      this.save();
      return;
    }

    // 场景 3：整单播放或原歌单为空时的常规歌单重设
    if (playlistId !== null && playlistId !== undefined) {
      this.playlistId = String(playlistId);
    } else {
      this.playlistId = null;
    }

    if (this.playMode === 'shuffle' && tracks.length > 1) {
      if (!isExplicitTrack && startIndex === 0) {
        // 场景 3.1：整单随机播放（播放全部 / 点击歌单播放按钮）
        this.queue = shuffleArray(tracks);
        this.qIndex = 0;
      } else {
        // 场景 3.2：在随机模式下点击了指定单曲（startIndex）
        const validIdx = startIndex >= 0 && startIndex < tracks.length ? startIndex : 0;
        const target = tracks[validIdx];
        const others = tracks.filter((_, i) => i !== validIdx);
        this.queue = [target, ...shuffleArray(others)];
        this.qIndex = 0;
      }
    } else {
      this.queue = [...tracks];
      this.qIndex = startIndex >= 0 && startIndex < tracks.length ? startIndex : 0;
    }

    this.curTime = 0;
    this.save();
  }

  /**
   * 从队列移除指定索引曲目 (委托 pwa-audio-player PlaylistManager 保证游标安全)
   */
  removeItem(realIndex: number) {
    if (realIndex < 0 || realIndex >= this.queue.length) return;
    const pm = new PlaylistManager(this.queue, this.qIndex);
    const removed = pm.remove(realIndex);
    if (removed) {
      this.queue = pm.getQueue();
      this.qIndex = pm.getCurrentIndex();
      this.save();
    }
  }

  /**
   * 清空整个播放队列
   */
  clearQueue() {
    this.queue = [];
    this.qIndex = 0;
    this.curTime = 0;
    this.duration = 0;
    this.playing = false;
    this.loading = false;
    this.playlistId = null;
    this.save();
  }

  /**
   * 切换仅播服务器过滤
   */
  toggleServerOnly(val: boolean) {
    this.serverOnly = val;
    if (val) this.offlineOnly = false;
    this.save();
  }

  /**
   * 切换纯离线模式过滤
   */
  toggleOfflineOnly(val: boolean) {
    this.offlineOnly = val;
    if (val) this.serverOnly = false;
    this.save();
  }

  /**
   * 切换跳过试听策略
   */
  toggleAutoSkipTrial(val: boolean) {
    this.autoSkipTrial = val;
    this.save();
  }

  /**
   * 状态持久化写入 LocalStorage
   */
  save() {
    savePlayerStateToStorage({
      queue: this.queue,
      qIndex: this.qIndex,
      playMode: this.playMode,
      curTime: this.curTime,
      autoSkipTrial: this.autoSkipTrial,
      serverOnly: this.serverOnly,
      offlineOnly: this.offlineOnly,
      playlistId: this.playlistId
    });
  }

  /**
   * 从 LocalStorage 恢复状态
   */
  restore() {
    const s = loadPlayerStateFromStorage();
    if (!s.queue?.length) return;
    this.queue = s.queue;
    this.qIndex = s.qIndex ?? 0;
    if (s.playMode) this.playMode = s.playMode;
    if (s.autoSkipTrial !== undefined) this.autoSkipTrial = s.autoSkipTrial;
    if (s.serverOnly !== undefined) this.serverOnly = s.serverOnly;
    if (s.offlineOnly !== undefined) this.offlineOnly = s.offlineOnly;
    if (s.curTime && s.curTime > 0) this.curTime = s.curTime;
    if (s.playlistId) this.playlistId = s.playlistId;
  }
}

export const playerStore = new PlayerStore();
