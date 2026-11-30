<script lang="ts">
  import type { AiSongAnalysis } from '../../lib/aiStudio/aiStudioTypes';
  import { showToast } from '../../lib/toast.svelte';
  import { X, Copy, Check } from '@lucide/svelte';

  let {
    open = false,
    analysis = null,
    promptPreview = '',
    lyricPreview = '',
    onClose
  } = $props<{
    open: boolean;
    analysis?: AiSongAnalysis | null;
    promptPreview?: string;
    lyricPreview?: string;
    onClose: () => void;
  }>();

  // 实时预览模式（提取中）vs 完整分析模式（提取完成）
  let isLivePreview = $derived(!analysis && (!!promptPreview || !!lyricPreview));

  let activeTab = $state<'prompt' | 'lyric' | 'summary'>('prompt');
  let copied = $state(false);

  function getActiveContent(): string {
    if (activeTab === 'prompt') {
      if (isLivePreview) return promptPreview || '（Prompt 尚未生成，Agent 仍在分析中...）';
      return analysis?.promptUsed || '当前记录为旧版缓存，暂无原始 Prompt 快照。\n请点击「重新提取」按钮，即可保存并查看完整 Prompt 原文。';
    }
    if (activeTab === 'lyric') {
      if (isLivePreview) return lyricPreview || '（歌词尚未获取，Agent 仍在分析中...）';
      return analysis?.lyric?.trim() ? analysis.lyric : '（未获取到歌词文本 / 纯器乐作品）';
    }
    return analysis?.analysisSummary || '（提取中，完整报告稍后生成）';
  }

  function copyActive() {
    navigator.clipboard.writeText(getActiveContent());
    copied = true;
    showToast('已复制到剪贴板', 'success');
    setTimeout(() => { copied = false; }, 1800);
  }
</script>

{#if open}
  <!-- 极简克制风格：原曲特征解析细节弹窗 -->
  <div
    class="fixed inset-0 z-[10020] bg-black/75 flex items-center justify-center p-4"
    role="dialog"
    aria-modal="true"
    aria-label="原曲特征解析细节"
    tabindex="-1"
    onkeydown={(e) => { if (e.key === 'Escape') onClose(); }}
    onclick={(e) => { if (e.target === e.currentTarget) onClose(); }}
  >
    <div class="w-full max-w-2xl max-h-[82vh] bg-[#0f0f11] border border-white/15 rounded-2xl flex flex-col overflow-hidden shadow-2xl text-xs text-zinc-200">
      <!-- 头部 -->
      <div class="px-4 py-3 border-b border-white/10 flex items-center justify-between shrink-0">
        <div class="flex items-baseline gap-2 min-w-0">
          <span class="font-semibold text-sm text-white shrink-0">解析细节</span>
          <span class="text-[11px] text-zinc-400 truncate">
            {#if isLivePreview}
              <span class="text-amber-400/80">提取中 · 实时预览</span>
            {:else if analysis}
              《{analysis.title}》- {analysis.artist} · {analysis.format?.toUpperCase()} {analysis.bitrate}k / {analysis.sampleRate}Hz
            {/if}
          </span>
        </div>
        <button
          type="button"
          class="w-7 h-7 rounded-full bg-white/5 hover:bg-white/15 flex items-center justify-center text-zinc-400 hover:text-white cursor-pointer transition-colors"
          onclick={onClose}
          title="关闭"
        >
          <X size={14} />
        </button>
      </div>

      <!-- 切换 Tab + 复制 -->
      <div class="px-4 py-2.5 border-b border-white/10 flex items-center justify-between gap-2 shrink-0 bg-black/20">
        <div class="flex items-center gap-1 p-0.5 bg-black/40 rounded-lg border border-white/5">
          <button
            type="button"
            class="px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors {activeTab === 'prompt' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-white'}"
            onclick={() => { activeTab = 'prompt'; }}
          >
            Agent Prompt
          </button>
          <button
            type="button"
            class="px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors {activeTab === 'lyric' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-white'}"
            onclick={() => { activeTab = 'lyric'; }}
          >
            传入歌词
          </button>
          <button
            type="button"
            class="px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors {activeTab === 'summary' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-white'}"
            onclick={() => { activeTab = 'summary'; }}
          >
            完整报告
          </button>
        </div>

        <button
          type="button"
          class="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 hover:text-white border border-white/10 flex items-center gap-1 cursor-pointer transition-colors text-[11px]"
          onclick={copyActive}
        >
          {#if copied}
            <Check size={12} class="text-emerald-400" />
            <span class="text-emerald-400">已复制</span>
          {:else}
            <Copy size={12} />
            <span>复制</span>
          {/if}
        </button>
      </div>

      <!-- 正文展示区 -->
      <div class="flex-1 overflow-y-auto p-4 bg-black/30">
        <pre class="font-mono text-[11px] text-zinc-300 leading-relaxed whitespace-pre-wrap break-words select-all">{getActiveContent()}</pre>
      </div>
    </div>
  </div>
{/if}
