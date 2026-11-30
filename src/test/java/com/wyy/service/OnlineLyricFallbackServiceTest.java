package com.wyy.service;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.test.util.ReflectionTestUtils;

import com.alibaba.fastjson.JSONObject;

import static org.mockito.ArgumentMatchers.*;

@DisplayName("🎵 OnlineLyricFallbackService 在线歌词兜底单元测试")
public class OnlineLyricFallbackServiceTest {

    private static class StubOnlineLyricFallbackService extends OnlineLyricFallbackService {
        final List<String> calledUrls = new ArrayList<>();
        String searchResponse = "";
        String songSearchResponse = "";
        String hashSearchResponse = "";
        String downloadResponse = "";
        String lrclibResponse = "";

        @Override
        protected String httpGet(String url, Map<String, String> params) {
            calledUrls.add(url);
            if (url.contains("lrclib.net")) {
                return lrclibResponse;
            }
            if (url.contains("/search/song")) {
                return songSearchResponse;
            }
            if (url.contains("krcs.kugou.com/search")) {
                if (params != null && params.containsKey("hash") && !hashSearchResponse.isEmpty()) {
                    return hashSearchResponse;
                }
                return searchResponse;
            }
            if (url.contains("/download")) {
                return downloadResponse;
            }
            return "";
        }
    }

    @Test
    @DisplayName("酷狗候选评分优先完整官方歌词，自动避开 30s UGC 短片段与伴奏")
    public void testKugouCandidateScoringPrefersFullOfficialLyrics() {
        StubOnlineLyricFallbackService service = new StubOnlineLyricFallbackService();

        JSONObject ugcShort = new JSONObject();
        ugcShort.put("id", "111");
        ugcShort.put("accesskey", "k1");
        ugcShort.put("song", "夜的第七章");
        ugcShort.put("singer", "周杰伦");
        ugcShort.put("product_from", "ugc");
        ugcShort.put("duration", 32417L);

        JSONObject instrumental = new JSONObject();
        instrumental.put("id", "222");
        instrumental.put("accesskey", "k2");
        instrumental.put("song", "夜的第七章 (伴奏)");
        instrumental.put("singer", "周杰伦");
        instrumental.put("product_from", "官方推荐歌词");
        instrumental.put("duration", 228000L);

        JSONObject officialFull = new JSONObject();
        officialFull.put("id", "333");
        officialFull.put("accesskey", "k3");
        officialFull.put("song", "夜的第七章");
        officialFull.put("singer", "周杰伦");
        officialFull.put("product_from", "官方推荐歌词");
        officialFull.put("duration", 223059L);

        service.searchResponse = "{\"status\":200,\"candidates\":["
                + ugcShort.toJSONString() + ","
                + instrumental.toJSONString() + ","
                + officialFull.toJSONString() + "]}";

        String realLrc = "\uFEFF[00:00.00]作词：黄俊郎\n[00:10.50]1983年小巷 12月晴朗";
        String b64 = Base64.getEncoder().encodeToString(realLrc.getBytes(StandardCharsets.UTF_8));
        service.downloadResponse = "{\"content\":\"" + b64 + "\"}";

        OnlineLyricFallbackService.LyricResult result =
                service.findFallbackLyric(401078307L, "夜的第七章", "周杰伦", 228675L);

        Assertions.assertNotNull(result);
        Assertions.assertEquals("kugou", result.getSource());
        Assertions.assertTrue(result.getLyric().contains("1983年小巷"));
        Assertions.assertFalse(result.getLyric().startsWith("\uFEFF"), "BOM should be stripped");
        Assertions.assertEquals(2, service.calledUrls.size());

        // Second call hits 30-min cache without extra network requests
        OnlineLyricFallbackService.LyricResult cached =
                service.findFallbackLyric(401078307L, "夜的第七章", "周杰伦", 228675L);
        Assertions.assertNotNull(cached);
        Assertions.assertEquals(2, service.calledUrls.size());
    }

    @Test
    @DisplayName("酷狗无结果时自动回退至网易云官方曲库搜歌拉取歌词与翻译")
    public void testFallbackToNeteaseCatalogWhenKugouEmpty() throws Exception {
        StubOnlineLyricFallbackService service = new StubOnlineLyricFallbackService();
        service.searchResponse = "{\"status\":200,\"candidates\":[]}";

        NeteaseAPIService mockApi = Mockito.mock(NeteaseAPIService.class);
        ReflectionTestUtils.setField(service, "neteaseAPIService", mockApi);

        Mockito.when(mockApi.checkReady()).thenReturn(true);
        Mockito.when(mockApi.searchMusic(anyString(), eq(5), eq(0), eq(1)))
                .thenReturn("{\"result\":{\"songs\":[{\"id\":186016,\"name\":\"晴天\",\"ar\":[{\"name\":\"周杰伦\"}]}]}}");
        Mockito.when(mockApi.getLyric(eq(186016L)))
                .thenReturn("{\"lrc\":{\"lyric\":\"[00:00.00]故事的小黄花\"},\"tlyric\":{\"lyric\":\"[00:00.00]Translation\"}}");

        OnlineLyricFallbackService.LyricResult result =
                service.findFallbackLyric(401823313L, "晴天", "Jay Chou", 269000L);

        Assertions.assertNotNull(result);
        Assertions.assertEquals("netease_search", result.getSource());
        Assertions.assertTrue(result.getLyric().contains("故事的小黄花"));
        Assertions.assertEquals("[00:00.00]Translation", result.getTlyric());
    }

    @Test
    @DisplayName("兜底接口返回占位歌词 [00:00.00]暂无歌词 时自动忽略不采纳")
    public void testRejectsPlaceholderFallbackLyric() {
        StubOnlineLyricFallbackService service = new StubOnlineLyricFallbackService();

        JSONObject cand = new JSONObject();
        cand.put("id", "999");
        cand.put("accesskey", "k9");
        cand.put("song", "测试歌曲");
        cand.put("singer", "测试歌手");
        cand.put("product_from", "官方推荐歌词");
        cand.put("duration", 200000L);

        service.searchResponse = "{\"status\":200,\"candidates\":[" + cand.toJSONString() + "]}";
        String fakeB64 = Base64.getEncoder().encodeToString("[00:00.00]暂无歌词".getBytes(StandardCharsets.UTF_8));
        service.downloadResponse = "{\"content\":\"" + fakeB64 + "\"}";

        OnlineLyricFallbackService.LyricResult result =
                service.findFallbackLyric(123456L, "测试歌曲", "测试歌手", 200000L);

        Assertions.assertNull(result);
    }

    @Test
    @DisplayName("酷狗关键词无结果时通过歌曲搜索拿到 Hash 再查 krcs 词库，避开 Live 版本（烟花易冷 Jay Chou）")
    public void testKugouHashFallbackAvoidsLiveVariant() {
        StubOnlineLyricFallbackService service = new StubOnlineLyricFallbackService();
        service.searchResponse = "{\"status\":200,\"candidates\":[]}";
        service.songSearchResponse = "{\"data\":{\"info\":["
                + "{\"songname\":\"烟花易冷 (2018 现场 Live)\",\"singername\":\"周杰伦\",\"hash\":\"livehash\",\"duration\":122},"
                + "{\"songname\":\"烟花易冷\",\"singername\":\"周杰伦\",\"hash\":\"studiohash\",\"duration\":263}"
                + "]}}";
        service.hashSearchResponse = "{\"status\":200,\"candidates\":[{"
                + "\"id\":\"888\",\"accesskey\":\"hk8\",\"song\":\"烟花易冷\",\"singer\":\"周杰伦\","
                + "\"product_from\":\"官方推荐歌词\",\"duration\":263418}]}";

        String studioLrc = "[00:11.67]繁华声 遁入空门 折煞了世人";
        service.downloadResponse = "{\"content\":\""
                + Base64.getEncoder().encodeToString(studioLrc.getBytes(StandardCharsets.UTF_8)) + "\"}";

        OnlineLyricFallbackService.LyricResult result =
                service.findFallbackLyric(185811L, "烟花易冷", "Jay Chou", 263000L);

        Assertions.assertNotNull(result);
        Assertions.assertEquals("kugou", result.getSource());
        Assertions.assertTrue(result.getLyric().contains("繁华声 遁入空门"));
        Assertions.assertTrue(service.calledUrls.stream().anyMatch(u -> u.contains("/search/song")));
    }

    @Test
    @DisplayName("酷狗与网易云均无结果时回退 LRCLIB 同步歌词，并在候选列表中汇聚多源")
    public void testLrclibFallbackAndMultiSourceCandidates() {
        StubOnlineLyricFallbackService service = new StubOnlineLyricFallbackService();
        service.searchResponse = "{\"status\":200,\"candidates\":[]}";
        service.songSearchResponse = "{\"data\":{\"info\":[]}}";
        service.lrclibResponse = "[{"
                + "\"id\":9001,\"trackName\":\"烟花易冷\",\"artistName\":\"Jay Chou\",\"duration\":263.2,\"instrumental\":false,"
                + "\"syncedLyrics\":\"[00:11.03] 繁華聲 遁入空門 折煞了世人\\n[00:16.88] 夢偏冷 輾轉一生 情債又幾本\""
                + "}]";

        OnlineLyricFallbackService.LyricResult result =
                service.findFallbackLyric(185811L, "烟花易冷", "Jay Chou", 263000L);

        Assertions.assertNotNull(result);
        Assertions.assertEquals("lrclib", result.getSource());
        Assertions.assertTrue(result.getLyric().contains("繁華聲 遁入空門"));

        List<OnlineLyricFallbackService.LyricCandidate> cands =
                service.searchCandidates(185811L, "烟花易冷", "Jay Chou", 263000L);
        Assertions.assertEquals(1, cands.size());
        Assertions.assertEquals("lrclib", cands.get(0).getSource());
        Assertions.assertEquals("LRCLIB", cands.get(0).getTag());
    }
}
