import { render, fireEvent, waitFor } from '@testing-library/svelte';
import { describe, it, expect, vi } from 'vitest';
import DesktopSearchView from './DesktopSearchView.svelte';
import { api } from '../../lib/api';

vi.mock('../../lib/api', () => ({
  api: {
    search: vi.fn().mockImplementation((query: string, type: string) => {
      if (type === '100') {
        return Promise.resolve({
          code: '000000',
          data: {
            artists: [
              { id: 6452, name: '周杰伦', picUrl: '/jay.png', albumSize: 30, musicSize: 300 }
            ]
          }
        });
      }
      return Promise.resolve({
        code: '000000',
        data: {
          songs: [
            { id: 1001, name: '七里香', ar: [{ name: '周杰伦' }], al: { name: '七里香', picUrl: '/cover.png' } }
          ]
        }
      });
    }),
    artist: vi.fn().mockResolvedValue({
      code: '000000',
      data: {
        artist: {
          id: 6452,
          name: '周杰伦',
          picUrl: '/jay.png',
          albumSize: 30,
          musicSize: 300,
          songs: [
            { id: 1001, name: '晴天', ar: [{ name: '周杰伦' }], al: { name: '叶惠美' } },
            { id: 1002, name: '七里香', ar: [{ name: '周杰伦' }], al: { name: '七里香' } }
          ]
        }
      }
    }),
    album: vi.fn().mockResolvedValue({
      code: '000000',
      data: {
        album: {
          id: 12345,
          name: '范特西',
          picUrl: '/fantasy.png',
          publishTime: 1000483200000,
          artist: { name: '周杰伦' }
        },
        songs: [
          { id: 2001, name: '爱在西元前', ar: [{ name: '周杰伦' }] },
          { id: 2002, name: '简单爱', ar: [{ name: '周杰伦' }] }
        ]
      }
    }),
    downloadSingle: vi.fn().mockResolvedValue({ code: '000000', data: { status: 'SUCCESS' } }),
    downloadAlbum: vi.fn().mockResolvedValue({ code: '000000' }),
    downloadPlaylist: vi.fn().mockResolvedValue({ code: '000000' })
  }
}));

describe('DesktopSearchView', () => {
  it('renders search controls and allows typing keyword', async () => {
    const { getByTestId, getByPlaceholderText } = render(DesktopSearchView, {
      props: {
        onPlaylist: vi.fn(),
        showToast: vi.fn()
      }
    });

    const input = getByPlaceholderText(/搜索歌曲、歌手/i) as HTMLInputElement;
    expect(input).toBeInTheDocument();

    await fireEvent.input(input, { target: { value: '周杰伦' } });
    expect(input.value).toBe('周杰伦');
  });

  it('triggers search and renders track table', async () => {
    const { getByTestId, getByPlaceholderText, findAllByText } = render(DesktopSearchView, {
      props: {
        onPlaylist: vi.fn(),
        showToast: vi.fn()
      }
    });

    const input = getByPlaceholderText(/搜索歌曲、歌手/i) as HTMLInputElement;
    await fireEvent.input(input, { target: { value: '周杰伦' } });

    const searchBtn = getByTestId('desktop-search-btn');
    await fireEvent.click(searchBtn);

    const songTitles = await findAllByText('七里香');
    expect(songTitles.length).toBeGreaterThanOrEqual(1);
  });

  it('switches search types', async () => {
    const { getByTestId } = render(DesktopSearchView, {
      props: {
        onPlaylist: vi.fn(),
        showToast: vi.fn()
      }
    });

    const albumTypeBtn = getByTestId('search-type-10');
    await fireEvent.click(albumTypeBtn);
    expect(albumTypeBtn.className).toContain('bg-red-500');
  });

  it('displays artist ID and enables clicking to view top 50 songs', async () => {
    const { getByTestId, getByPlaceholderText, findByText, findByTestId } = render(DesktopSearchView, {
      props: {
        onPlaylist: vi.fn(),
        showToast: vi.fn()
      }
    });

    // 切换到歌手搜索
    const artistTypeBtn = getByTestId('search-type-100');
    await fireEvent.click(artistTypeBtn);

    const input = getByPlaceholderText(/搜索歌曲、歌手/i) as HTMLInputElement;
    await fireEvent.input(input, { target: { value: '周杰伦' } });

    const searchBtn = getByTestId('desktop-search-btn');
    await fireEvent.click(searchBtn);

    // 验证显示歌手卡片与 ID
    const artistCardId = await findByText('(ID: 6452)');
    expect(artistCardId).toBeInTheDocument();

    // 点击进入热门 50 首
    const top50Btn = await findByTestId('btn-artist-view-top50');
    expect(top50Btn).toBeInTheDocument();
    await fireEvent.click(top50Btn);

    // 验证切换到 DesktopArtistDetail
    const detailHeader = await findByTestId('desktop-artist-detail');
    expect(detailHeader).toBeInTheDocument();

    const topSong = await findByText('晴天');
    expect(topSong).toBeInTheDocument();
  });

  it('opens DesktopAlbumDetail and fetches album tracks when jumpToAlbum is triggered', async () => {
    const { jumpToAlbum } = await import('../../lib/router.svelte');

    const { findByTestId, findByText, queryByTestId } = render(DesktopSearchView, {
      props: {
        onPlaylist: vi.fn(),
        showToast: vi.fn()
      }
    });

    jumpToAlbum('12345', '范特西');

    const detailView = await findByTestId('desktop-album-detail');
    expect(detailView).toBeInTheDocument();
    expect(api.album).toHaveBeenCalledWith('12345');

    const track = await findByText('爱在西元前');
    expect(track).toBeInTheDocument();

    // 点击返回搜索列表可回到搜索主界面
    const backBtn = await findByTestId('btn-back-search');
    await fireEvent.click(backBtn);
    await waitFor(() => {
      expect(queryByTestId('desktop-album-detail')).not.toBeInTheDocument();
    });
  });

  it('falls back to album search when jumpToAlbum is triggered without albumId', async () => {
    const { jumpToAlbum } = await import('../../lib/router.svelte');

    const { getByTestId, getByPlaceholderText } = render(DesktopSearchView, {
      props: {
        onPlaylist: vi.fn(),
        showToast: vi.fn()
      }
    });

    jumpToAlbum('', '范特西');

    await waitFor(() => {
      const albumTypeBtn = getByTestId('search-type-10');
      expect(albumTypeBtn.className).toContain('bg-red-500');
    });

    const input = getByPlaceholderText(/搜索歌曲、歌手/i) as HTMLInputElement;
    expect(input.value).toBe('范特西');
    expect(api.search).toHaveBeenCalledWith('范特西', '10', expect.any(String));
  });
});
