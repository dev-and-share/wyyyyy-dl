import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte';
import AiStudioModal from './AiStudioModal.svelte';
import { aiStudioStore } from '../../lib/aiStudio/aiStudioStore.svelte';

describe('AiStudioModal Component Tests', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    aiStudioStore.reset();
  });

  it('renders minimize button instead of close X and minimizes to background without stopping task', async () => {
    aiStudioStore.isOpen = true;
    aiStudioStore.currentTrack = { id: 186016, name: '晴天', artist: '周杰伦' };
    aiStudioStore.analyzing = true;

    const { getByLabelText, getByText } = render(AiStudioModal);
    const minimizeBtn = getByLabelText('收起工作台');
    expect(getByText('收起')).toBeDefined();

    await fireEvent.click(minimizeBtn);

    expect(aiStudioStore.isOpen).toBe(false);
    expect(aiStudioStore.analyzing).toBe(true);
    expect(aiStudioStore.currentTrack?.id).toBe(186016);
  });

  it('disables 全新开始 button while an AI task is active', () => {
    aiStudioStore.isOpen = true;
    aiStudioStore.currentTrack = { id: 186016, name: '晴天', artist: '周杰伦' };
    aiStudioStore.generating = true;

    const { getByTitle } = render(AiStudioModal);
    const retryBtn = getByTitle('清除当前状态并重新提取乐理特征 (Retry)') as HTMLButtonElement;
    expect(retryBtn.disabled).toBe(true);
  });
});
