import { render, fireEvent, waitFor } from '@testing-library/svelte';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import LyricCandidateModal from './LyricCandidateModal.svelte';
import LyricPanel from './LyricPanel.svelte';
import { api } from '../lib/api';

vi.mock('../lib/api', () => ({
  api: {
    songV1: vi.fn().mockResolvedValue({ code: '000000', data: { lyric: '', lyricSource: 'none' } }),
    songLyricCandidates: vi.fn(),
    songLyricSelect: vi.fn()
  }
}));

describe('LyricCandidateModal Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const sampleTrack = {
    id: 185811,
    name: '烟花易冷',
    artist: 'Jay Chou',
    dt: 263000,
    lyric: '',
    lyricSource: 'kugou'
  };

  it('loads candidates and applies selected candidate lyric', async () => {
    (api.songLyricCandidates as any).mockResolvedValueOnce({
      code: '000000',
      data: {
        currentLyricSource: 'kugou',
        candidates: [
          {
            candidateId: 'kugou:888',
            source: 'kugou',
            title: '烟花易冷',
            artist: '周杰伦',
            durationMs: 263418,
            tag: '官方推荐歌词',
            preview: '繁华声 遁入空门 折煞了世人',
            lyric: '[00:11.67]繁华声 遁入空门 折煞了世人',
            tlyric: null
          }
        ]
      }
    });
    (api.songLyricSelect as any).mockResolvedValueOnce({
      code: '000000',
      data: {
        lyric: '[00:11.67]繁华声 遁入空门 折煞了世人',
        lyricSource: 'manual'
      }
    });

    const onUpdated = vi.fn();
    const onClose = vi.fn();
    const { getByText } = render(LyricCandidateModal, {
      props: { track: { ...sampleTrack }, onUpdated, onClose }
    });

    await waitFor(() => {
      expect(getByText('官方推荐歌词')).toBeInTheDocument();
      expect(getByText(/繁华声 遁入空门/)).toBeInTheDocument();
    });

    expect(api.songLyricCandidates).toHaveBeenCalledWith({
      id: 185811,
      name: '烟花易冷',
      artist: 'Jay Chou',
      durationMs: 263000
    });

    await fireEvent.click(getByText('使用此歌词'));

    await waitFor(() => {
      expect(api.songLyricSelect).toHaveBeenCalledWith({
        songId: 185811,
        name: '烟花易冷',
        artist: 'Jay Chou',
        action: 'select',
        lyric: '[00:11.67]繁华声 遁入空门 折煞了世人',
        tlyric: undefined,
        source: 'manual'
      });
      expect(onUpdated).toHaveBeenCalledWith('[00:11.67]繁华声 遁入空门 折煞了世人', 'manual');
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('clears lyrics and marks track as none when clicking clear button', async () => {
    (api.songLyricCandidates as any).mockResolvedValueOnce({
      code: '000000',
      data: { currentLyricSource: 'netease', candidates: [] }
    });
    (api.songLyricSelect as any).mockResolvedValueOnce({
      code: '000000',
      data: { lyric: '', lyricSource: 'none' }
    });

    const onUpdated = vi.fn();
    const onClose = vi.fn();
    const { getByText } = render(LyricCandidateModal, {
      props: { track: { ...sampleTrack }, onUpdated, onClose }
    });

    await waitFor(() => {
      expect(getByText('清除歌词并关闭自动匹配')).toBeInTheDocument();
    });

    await fireEvent.click(getByText('清除歌词并关闭自动匹配'));

    await waitFor(() => {
      expect(api.songLyricSelect).toHaveBeenCalledWith({
        songId: 185811,
        name: '烟花易冷',
        artist: 'Jay Chou',
        action: 'clear'
      });
      expect(onUpdated).toHaveBeenCalledWith('', 'none');
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('opens candidate picker from LyricPanel empty state without triggering songV1 when lyricSource is none', async () => {
    (api.songLyricCandidates as any).mockResolvedValueOnce({
      code: '000000',
      data: { currentLyricSource: 'none', candidates: [] }
    });

    const { getByText } = render(LyricPanel, {
      props: {
        track: { ...sampleTrack, lyricSource: 'none' },
        currentTime: 0,
        onSeekTime: vi.fn()
      }
    });

    expect(api.songV1).not.toHaveBeenCalled();
    await fireEvent.click(getByText('选择 / 纠偏歌词'));

    await waitFor(() => {
      expect(api.songLyricCandidates).toHaveBeenCalled();
    });
  });

  it('auto-fetches fallback lyric for external mf_ track lacking NetEase songId', async () => {
    (api.songLyricCandidates as any).mockResolvedValueOnce({
      code: '000000',
      data: {
        currentLyricSource: null,
        candidates: [
          {
            candidateId: 'lrclib:9001',
            source: 'lrclib',
            title: '烟花易冷',
            artist: 'Jay Chou',
            durationMs: 263000,
            tag: 'LRCLIB',
            preview: '繁華聲 遁入空門',
            lyric: '[00:11.03] 繁華聲 遁入空門 折煞了世人'
          }
        ]
      }
    });

    const { getByText } = render(LyricPanel, {
      props: {
        track: { id: 'mf_ext_1', name: '烟花易冷', artist: 'Jay Chou', dt: 263000, lyric: '' },
        currentTime: 12,
        onSeekTime: vi.fn()
      }
    });

    await waitFor(() => {
      expect(api.songLyricCandidates).toHaveBeenCalledWith({
        name: '烟花易冷',
        artist: 'Jay Chou',
        durationMs: 263000
      });
      expect(getByText('繁華聲 遁入空門 折煞了世人')).toBeInTheDocument();
    });
  });
});
