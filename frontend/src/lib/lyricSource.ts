import { t } from './i18n/index.svelte';

export function getLyricSourceLabel(source?: string | null): string {
  switch ((source || '').toLowerCase()) {
    case 'netease':
      return t('player.lyricSourceNetease');
    case 'kugou':
      return t('player.lyricSourceKugou');
    case 'netease_search':
      return t('player.lyricSourceNeteaseSearch');
    case 'lrclib':
      return t('player.lyricSourceLrclib');
    case 'manual':
      return t('player.lyricSourceManual');
    case 'none':
      return t('player.lyricSourceNone');
    default:
      return source ? String(source) : '-';
  }
}
