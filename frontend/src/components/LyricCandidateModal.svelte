<script lang="ts">
  import { onMount } from 'svelte';
  import { Loader2, Check, Trash2, Sparkles, Music } from '@lucide/svelte';
  import Modal from './Modal.svelte';
  import { api } from '../lib/api';
  import { formatArtist, formatTime } from '../lib/utils';
  import { showToast } from '../lib/toast.svelte';
  import { playerStore } from '../lib/player/playerStore.svelte';
  import { getLyricSourceLabel } from '../lib/lyricSource';
  import { t } from '../lib/i18n/index.svelte';

  interface CandidateItem {
    candidateId: string;
    source: string;
    title: string;
    artist: string;
    durationMs: number;
    tag: string;
    preview: string;
    lyric: string;
    tlyric?: string | null;
  }

  let {
    track,
    onUpdated,
    onClose
  } = $props<{
    track: any;
    onUpdated: (lyric: string, lyricSource: string) => void;
    onClose: () => void;
  }>();

  let loading = $state(true);
  let submitting = $state(false);
  let currentSource = $state<string | null>(null);
  let candidates = $state<CandidateItem[]>([]);

  const trackArtist = $derived(formatArtist(track?.artist) || (typeof track?.artist === 'string' ? track.artist : '') || '');
  const numericSongId = $derived.by(() => {
    const num = Number(track?.id);
    return !isNaN(num) && num > 0 && !String(track?.id || '').startsWith('mf_') ? num : undefined;
  });

  onMount(async () => {
    currentSource = track?.lyricSource || null;
    loading = true;
    try {
      const durationMs =
        playerStore.activeTrack?.id === track?.id && playerStore.duration > 0
          ? Math.round(playerStore.duration * 1000)
          : (Number(track?.dt) || 0);
      const res = await api.songLyricCandidates({
        id: numericSongId,
        name: track?.name || '',
        artist: trackArtist,
        durationMs
      });
      if (res?.code === '000000' && res.data) {
        if (res.data.currentLyricSource) {
          currentSource = res.data.currentLyricSource;
        }
        candidates = Array.isArray(res.data.candidates) ? res.data.candidates : [];
      }
    } catch {
      candidates = [];
    } finally {
      loading = false;
    }
  });

  async function handleSelect(cand: CandidateItem) {
    if (submitting) return;
    submitting = true;
    try {
      const res = await api.songLyricSelect({
        songId: numericSongId,
        name: track?.name || '',
        artist: trackArtist,
        action: 'select',
        lyric: cand.lyric,
        tlyric: cand.tlyric || undefined,
        source: 'manual'
      });
      if (res?.code === '000000' && res.data) {
        onUpdated(res.data.lyric || cand.lyric, res.data.lyricSource || 'manual');
        onClose();
      } else {
        showToast(res?.msg || 'Failed to update lyric', 'error');
      }
    } catch (err: any) {
      showToast(err?.message || 'Failed to update lyric', 'error');
    } finally {
      submitting = false;
    }
  }

  async function handleClear() {
    if (submitting) return;
    submitting = true;
    try {
      const res = await api.songLyricSelect({
        songId: numericSongId,
        name: track?.name || '',
        artist: trackArtist,
        action: 'clear'
      });
      if (res?.code === '000000') {
        onUpdated('', 'none');
        showToast(t('player.lyricClearedMsg'), 'info');
        onClose();
      } else {
        showToast(res?.msg || 'Failed to clear lyric', 'error');
      }
    } catch (err: any) {
      showToast(err?.message || 'Failed to clear lyric', 'error');
    } finally {
      submitting = false;
    }
  }
</script>

<Modal
  title={t('player.lyricPickerTitle')}
  icon="✨"
  maxWidth="max-w-[560px]"
  zIndex="z-[100030]"
  {onClose}
>
  <div class="p-4 flex flex-col gap-3">
    <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10">
      <div class="min-w-0 flex items-center gap-2">
        <Music size={15} class="text-red-500 shrink-0" />
        <span class="text-sm font-semibold truncate">{track?.name || '-'}</span>
        {#if trackArtist}
          <span class="text-xs opacity-60 truncate">- {trackArtist}</span>
        {/if}
      </div>
      <span class="shrink-0 text-[11px] px-2 py-0.5 rounded-full bg-black/10 dark:bg-white/10 font-medium">
        {t('player.lyricCurrentSource')}: {getLyricSourceLabel(currentSource)}
      </span>
    </div>

    {#if loading}
      <div class="py-12 flex flex-col items-center justify-center gap-2.5 text-sm opacity-70">
        <Loader2 size={24} class="animate-spin text-red-500" />
        <span>{t('player.lyricSearching')}</span>
      </div>
    {:else if candidates.length === 0}
      <div class="py-10 text-center text-sm opacity-60">
        {t('player.lyricNoCandidates')}
      </div>
    {:else}
      <div class="flex flex-col gap-2.5 max-h-[52vh] overflow-y-auto pr-1">
        {#each candidates as cand (cand.candidateId)}
          <div class="p-3 rounded-xl border border-black/10 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.04] hover:border-red-500/40 transition-colors flex flex-col gap-2">
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="text-sm font-semibold truncate">{cand.title}</span>
                  {#if cand.artist}
                    <span class="text-xs opacity-70 truncate">- {cand.artist}</span>
                  {/if}
                </div>
                <div class="flex items-center gap-1.5 mt-1 flex-wrap">
                  <span class="text-[11px] px-1.5 py-0.5 rounded bg-red-500/15 text-red-500 font-medium inline-flex items-center gap-1">
                    <Sparkles size={10} /> {cand.tag || getLyricSourceLabel(cand.source)}
                  </span>
                  {#if cand.durationMs > 0}
                    <span class="text-[11px] px-1.5 py-0.5 rounded bg-black/10 dark:bg-white/10 opacity-75 font-mono">
                      {formatTime(cand.durationMs / 1000)}
                    </span>
                  {/if}
                </div>
              </div>
              <button
                type="button"
                disabled={submitting}
                onclick={() => handleSelect(cand)}
                class="shrink-0 px-3 py-1.5 rounded-lg bg-red-500 hover:bg-red-600 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Check size={13} /> {t('player.lyricApply')}
              </button>
            </div>
            {#if cand.preview}
              <p class="text-xs opacity-70 leading-relaxed line-clamp-2 break-words">
                {cand.preview}
              </p>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <div class="flex items-center justify-between w-full px-4 py-3 border-t border-black/10 dark:border-white/10">
      <button
        type="button"
        disabled={submitting}
        onclick={handleClear}
        class="px-3 py-1.5 rounded-lg border border-red-500/35 text-red-500 hover:bg-red-500/10 disabled:opacity-50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
      >
        <Trash2 size={13} /> {t('player.lyricClearDisable')}
      </button>
    </div>
  {/snippet}
</Modal>
