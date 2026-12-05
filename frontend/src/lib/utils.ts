import { formatTime, parseTime, formatBytes } from 'pwa-audio-player';

export { formatTime, parseTime, formatBytes };
export function escapeHtml(s:string){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#039;')}
export function getApiCache(key:string){ try{ const r=localStorage.getItem('pwa_api_cache_'+key); return r?JSON.parse(r):null }catch{return null}}
export function setApiCache(key:string, data:any){ try{ localStorage.setItem('pwa_api_cache_'+key, JSON.stringify({data, timestamp:Date.now()}))}catch{}}
export function deleteApiCache(key:string){ try{ localStorage.removeItem('pwa_api_cache_'+key)}catch{}}

import { checkIsIOS, platform } from './platform';
export { platform };

/**
 * 检测是否为 iOS / iPadOS 设备环境
 * 注意：iOS Safari/Webview 对 HTML5 <audio> 的 volume 属性强制只读，无法通过 JS 调节，需由物理硬件按键控制。
 */
export function isIOS(): boolean {
  return checkIsIOS();
}

export function formatArtist(trackOrArtist: any): string {
  if (!trackOrArtist) return '';
  if (typeof trackOrArtist === 'string') {
    const s = trackOrArtist.trim();
    if (!s || s.toLowerCase() === 'null' || s.toLowerCase() === 'undefined') return '';
    return s;
  }
  if (Array.isArray(trackOrArtist)) {
    return trackOrArtist
      .map((a: any) => {
        if (typeof a === 'string') return a.trim();
        const n = a?.name ? String(a.name).trim() : '';
        if (n && n.toLowerCase() !== 'null' && n.toLowerCase() !== 'undefined') return n;
        if (Array.isArray(a?.alias) && a.alias[0]) return String(a.alias[0]).trim();
        return '';
      })
      .filter((n: string) => n && n.toLowerCase() !== 'null' && n.toLowerCase() !== 'undefined')
      .join('/');
  }
  if (typeof trackOrArtist === 'object') {
    const arList = trackOrArtist.ar || trackOrArtist.artists;
    if (Array.isArray(arList)) {
      const formatted = formatArtist(arList);
      if (formatted) return formatted;
    } else if (typeof arList === 'string') {
      const formatted = formatArtist(arList);
      if (formatted) return formatted;
    }
    const single = trackOrArtist.artist || trackOrArtist.ar_name;
    if (typeof single === 'string') {
      const formatted = formatArtist(single);
      if (formatted) return formatted;
    } else if (typeof single === 'object' && single?.name) {
      const formatted = formatArtist(single.name);
      if (formatted) return formatted;
    }
    // 兼容网易云私有云盘 pc.ar 与 privateCloud.artist
    const pc = trackOrArtist.pc || trackOrArtist.raw?.pc;
    if (pc) {
      const pcAr = pc.ar || pc.privateCloud?.artist;
      if (typeof pcAr === 'string' && pcAr.trim()) {
        const deduped = pcAr
          .split(/[;；/]/)
          .map((s: string) => s.trim())
          .filter(Boolean)
          .filter((v: string, i: number, arr: string[]) => arr.indexOf(v) === i)
          .join('/');
        return deduped || pcAr.trim();
      }
    }
  }
  return '';
}

export const DEFAULT_VINYL_COVER = `data:image/svg+xml;utf8,${encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">
  <circle cx="50" cy="50" r="48" fill="#18181b" stroke="#3f3f46" stroke-width="2"/>
  <circle cx="50" cy="50" r="42" fill="none" stroke="#27272a" stroke-width="0.8" stroke-dasharray="4 2"/>
  <circle cx="50" cy="50" r="36" fill="none" stroke="#27272a" stroke-width="0.8"/>
  <circle cx="50" cy="50" r="30" fill="none" stroke="#27272a" stroke-width="0.8" stroke-dasharray="3 1.5"/>
  <circle cx="50" cy="50" r="24" fill="none" stroke="#27272a" stroke-width="0.8"/>
  <circle cx="50" cy="50" r="18" fill="#ef4444"/>
  <circle cx="50" cy="50" r="6" fill="#18181b"/>
  <circle cx="50" cy="50" r="2.5" fill="#ffffff"/>
</svg>
`)}`;

/**
 * 规范化封面图片地址并自动添加 CDN 缩略裁剪参数：
 * 1. 自动将 http:// 升级为 https:// 避免 Mixed Content 阻塞与不安全警告
 * 2. 对在线 CDN 图片追加 ?param={size}y{size}，将数 MB 原始大图压缩为 10~30KB 缩略图
 * 3. 兜底默认黑胶唱片矢量封面
 */
export function formatCoverUrl(url: string | null | undefined, size = 300): string {
  if (!url || url === DEFAULT_VINYL_COVER) return DEFAULT_VINYL_COVER;
  const s = String(url).trim();
  if (!s || s.toLowerCase() === 'null' || s.toLowerCase() === 'undefined') return DEFAULT_VINYL_COVER;
  if (s.startsWith('data:') || s.startsWith('blob:') || s.startsWith('/')) return s;

  let clean = s.replace(/^http:\/\//i, 'https://');
  if (clean.includes('126.net') || clean.includes('music.163.com')) {
    if (/param=\d+y\d+/i.test(clean)) {
      clean = clean.replace(/param=\d+y\d+/i, `param=${size}y${size}`);
    } else {
      clean = clean.includes('?') ? `${clean}&param=${size}y${size}` : `${clean}?param=${size}y${size}`;
    }
  }
  return clean;
}

import PinyinMatch from 'pinyin-match';

function resolvePinyinMatchFn(): ((str: string, kw: string) => any) | null {
  const pm: any = PinyinMatch;
  if (!pm) return null;
  if (typeof pm.match === 'function') return pm.match.bind(pm);
  if (pm.default && typeof pm.default.match === 'function') return pm.default.match.bind(pm.default);
  if (typeof pm === 'function') return pm;
  if (typeof pm.default === 'function') return pm.default;
  return null;
}

const pinyinMatchFn = resolvePinyinMatchFn();

/**
 * 拼音与文本综合匹配工具：
 * 1. 优先普通包含匹配（大小写不敏感，极速响应）；
 * 2. 普通匹配未命中时，自动进行拼音（全拼、首字母缩写、多音字）匹配；
 * 3. 自动剥离常见书名号/引号干扰，支持空格分词多关键词全命中。
 */
/**
 * 校验指定音频 URL 是否为本地已下载/落盘流地址（严格排除 /stream/online 在线代理流）
 */
export function isLocalStreamUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  // 必须排除在线代理流
  if (url.includes('/stream/online') || url.includes('/v3/stream/online')) return false;
  // 真正的本地物理流格式：相对路径或本站路径下的 /v3/stream, /stream, /v3/history/stream，或明确带有本地标识 path=/historyId=
  const isRelative = url.startsWith('/') || !url.includes('://');
  const hasLocalStreamPath =
    url.includes('/v3/stream') ||
    url.includes('/stream/local') ||
    url.includes('/v3/history/stream') ||
    (isRelative && url.startsWith('/stream'));
  const hasLocalParam = url.includes('historyId=') || url.includes('path=');
  return Boolean(hasLocalStreamPath || hasLocalParam);
}

export function matchesKeyword(target: string | null | undefined, keyword: string | null | undefined): boolean {
  if (keyword === null || keyword === undefined) return false;
  const kw = String(keyword).trim().toLowerCase();
  if (!kw) return true;
  if (!target) return false;
  const str = String(target).toLowerCase();

  // 1. 直匹配：包含完整关键词或子串
  if (str.includes(kw)) return true;

  // 2. 空格分词多条件匹配 (例如 "andy 音乐")
  if (kw.includes(' ')) {
    const parts = kw.split(/\s+/).filter(Boolean);
    if (parts.length > 1 && parts.every(part => matchesKeyword(target, part))) {
      return true;
    }
  }

  // 3. 拼音匹配：支持全拼、简拼缩写、多音字
  if (pinyinMatchFn) {
    try {
      if (pinyinMatchFn(str, kw)) return true;
      // 去除常见标点符号干扰（如《》"“'”【】）二次匹配
      const cleanStr = str.replace(/[《》"“”'‘’【】「」『』\(\)\[\]（）]/g, '');
      if (cleanStr !== str && pinyinMatchFn(cleanStr, kw)) return true;
    } catch {}
  }

  return false;
}

/**
 * 🎯 从可能包含代理包装的 URL 中安全提取真实的原始音频直链 (http/https)
 */
export function extractRawAudioUrl(url?: string): string {
  if (!url) return '';
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  if (url.includes('/stream/online?') || url.includes('/plugin/proxy?')) {
    try {
      const parsed = new URL(url, 'http://localhost');
      const target = parsed.searchParams.get('url');
      if (target && (target.startsWith('http://') || target.startsWith('https://'))) {
        return target;
      }
    } catch {}
  }
  return url;
}

/**
 * 📋 Copy text to clipboard with execCommand fallback for non-HTTPS LAN origins.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  const value = String(text ?? '');
  if (!value) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {}
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) return true;
    }
  } catch {}
  return false;
}

/**
 * Format a timestamp (ms) or date string into YYYY-MM-DD.
 */
export function formatPublishTime(ts: unknown): string {
  if (!ts) return '-';
  if (typeof ts === 'number' || (typeof ts === 'string' && /^\d+$/.test(ts))) {
    const d = new Date(Number(ts));
    if (!isNaN(d.getTime())) {
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    }
  }
  return String(ts);
}


