package com.wyy.controller;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import java.util.Collections;

import com.wyy.dao.DownloadHistoryDAO;
import com.wyy.models.dtos.SingleMusicAnalysisRespDTO;
import com.wyy.models.dtos.TrackDTO;
import com.wyy.service.AnalysisService;
import com.wyy.service.NeteaseAPIService;

import static org.mockito.ArgumentMatchers.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@WebMvcTest(AnalysisController.class)
@TestPropertySource(properties = {
    "download.path=/tmp/test_download_path",
    "host.download.path=/tmp/test_download_path"
})
@DisplayName("🎵 音乐解析与智能播放控制器 AnalysisController 单元测试")
public class AnalysisControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private AnalysisService analysisService;

    @MockBean
    private NeteaseAPIService neteaseAPIService;

    @MockBean
    private DownloadHistoryDAO downloadHistoryDAO;

    @MockBean
    private com.wyy.service.MusicDownloadService musicDownloadService;

    @MockBean
    private com.wyy.service.storage.IStorageService storageService;

    @MockBean
    private com.wyy.service.AuthContextService authContextService;

    @MockBean
    private com.wyy.service.LyricPersistenceService lyricPersistenceService;

    @MockBean
    private com.wyy.service.OnlineLyricFallbackService onlineLyricFallbackService;

    @org.junit.jupiter.api.BeforeEach
    void setUpAuth() {
        Mockito.when(authContextService.isAuthEnabled()).thenReturn(false);
        Mockito.when(authContextService.isAdmin()).thenReturn(true);
        Mockito.when(lyricPersistenceService.readPersistedLyric(any(), any()))
                .thenReturn(new com.wyy.service.LyricPersistenceService.LyricReadResult(false, "", null));
    }

    @Test
    @DisplayName("测试 /v3/song: 当本地存在文件时，自动返回 /v3/stream 本地播放地址")
    public void testSongV1ReturnsLocalStreamUrlWhenFileExists() throws Exception {
        SingleMusicAnalysisRespDTO mockSong = new SingleMusicAnalysisRespDTO();
        mockSong.setId(1975924437L);
        mockSong.setName("用心良苦");
        mockSong.setAr_name("张宇");
        mockSong.setUrl("http://music.163.com/preview.mp3");

        Mockito.when(analysisService.analyzeSingleSong(eq(1975924437L), anyString())).thenReturn(mockSong);

        DownloadHistoryDAO.DownloadHistoryItem mockItem = new DownloadHistoryDAO.DownloadHistoryItem();
        mockItem.setId(88L);
        mockItem.setSongId(326696L);
        mockItem.setSongName("用心良苦");
        mockItem.setFileExists(true);
        mockItem.setFileSize(4251672L);

        Mockito.doCallRealMethod().when(analysisService).applyLocalTrackOverride(any(), any());
        Mockito.when(downloadHistoryDAO.findLocalFileBySongOrName(eq(1975924437L), eq("用心良苦"), eq("张宇")))
                .thenReturn(mockItem);

        mockMvc.perform(post("/v3/song")
                .param("id", "1975924437")
                .param("name", "用心良苦")
                .param("artist", "张宇")
                .param("level", "lossless"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.url").value("/v3/stream?id=326696&historyId=88"))
                .andExpect(jsonPath("$.data.isLocal").value(true))
                .andExpect(jsonPath("$.data.freeTrial").value(false))
                .andExpect(jsonPath("$.data.size").value("4.05MB"));
    }

    @Test
    @DisplayName("测试 /v3/search: 兼容 keywords 与 keyword 两种参数发起搜索")
    public void testSearchApiCompatibility() throws Exception {
        mockMvc.perform(post("/v3/search")
                .param("keywords", "周杰伦")
                .param("type", "1")
                .param("limit", "10"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"));

        mockMvc.perform(post("/v3/search")
                .param("keyword", "周杰伦")
                .param("type", "1")
                .param("limit", "10"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"));
    }

    @Test
    @DisplayName("测试 /v3/song: 试听歌曲在无本地匹配时保留 freeTrial=true，有本地匹配时 freeTrial 置为 false")
    public void testSongV1FreeTrialHandling() throws Exception {
        SingleMusicAnalysisRespDTO mockSong = new SingleMusicAnalysisRespDTO();
        mockSong.setId(12345L);
        mockSong.setName("Chupee");
        mockSong.setAr_name("Eric Hutchinson");
        mockSong.setUrl("http://music.163.com/trial.mp3");
        mockSong.setFreeTrial(true);
        mockSong.setFreeTrialDuration(30);

        Mockito.when(analysisService.analyzeSingleSong(eq(12345L), anyString())).thenReturn(mockSong);
        Mockito.when(downloadHistoryDAO.findLocalFileBySongOrName(eq(12345L), eq("Chupee"), eq("Eric Hutchinson")))
                .thenReturn(null);

        mockMvc.perform(post("/v3/song")
                .param("id", "12345")
                .param("name", "Chupee")
                .param("artist", "Eric Hutchinson")
                .param("level", "lossless"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.freeTrial").value(true))
                .andExpect(jsonPath("$.data.freeTrialDuration").value(30));
    }

    @Test
    @DisplayName("测试 /v3/like/list 和 /v3/like 红心接口")
    public void testLikeEndpoints() throws Exception {
        // 1. 测试获取红心列表
        Mockito.when(neteaseAPIService.getLikedSongIds(null))
                .thenReturn("{\"code\":200, \"ids\":[186016, 326696]}");

        mockMvc.perform(get("/v3/like/list"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data[0]").value(186016))
                .andExpect(jsonPath("$.data[1]").value(326696));

        // 2. 测试添加红心
        Mockito.when(neteaseAPIService.likeTrack(eq(186016L), eq(true)))
                .thenReturn("{\"code\":200, \"playlistId\":3554571}");

        mockMvc.perform(post("/v3/like")
                .param("id", "186016")
                .param("like", "true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data").value("ok"));
    }

    @Test
    @DisplayName("测试 /v3/playlist/subscribe 歌单收藏与取消收藏接口")
    public void testPlaylistSubscribeEndpoint() throws Exception {
        Mockito.when(neteaseAPIService.subscribePlaylist(eq(123456L), eq(true)))
                .thenReturn("{\"code\":200, \"message\":\"ok\"}");

        mockMvc.perform(post("/v3/playlist/subscribe")
                .param("id", "123456")
                .param("subscribe", "true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.code").value(200));

        Mockito.when(neteaseAPIService.subscribePlaylist(eq(123456L), eq(false)))
                .thenReturn("{\"code\":200, \"message\":\"ok\"}");

        mockMvc.perform(post("/v3/playlist/subscribe")
                .param("id", "123456")
                .param("subscribe", "false"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"));
    }

    @Test
    @DisplayName("测试 /v3/playlist/tracks/add 与 remove 歌单曲目增删接口")
    public void testPlaylistTracksManipulateEndpoints() throws Exception {
        // 添加歌曲
        Mockito.when(neteaseAPIService.addTracksToPlaylist(eq(123456L), anyList()))
                .thenReturn("{\"code\":200, \"count\":1}");

        mockMvc.perform(post("/v3/playlist/tracks/add")
                .param("playlistId", "123456")
                .param("trackIds", "186016,326696"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.addedCount").value(2));

        // 删除歌曲
        Mockito.when(neteaseAPIService.removeTracksFromPlaylist(eq(123456L), anyList()))
                .thenReturn("{\"code\":200, \"count\":1}");

        mockMvc.perform(post("/v3/playlist/tracks/remove")
                .param("playlistId", "123456")
                .param("trackIds", "186016"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.code").value(200));
    }

    @Test
    @DisplayName("测试 /v3/playlist/create 与 delete 歌单创建与删除接口")
    public void testPlaylistCreateAndDeleteEndpoints() throws Exception {
        // 创建歌单
        Mockito.when(neteaseAPIService.createPlaylist(eq("心动精选"), eq(false)))
                .thenReturn("{\"code\":200, \"id\":998877}");

        mockMvc.perform(post("/v3/playlist/create")
                .param("name", "心动精选")
                .param("isPrivate", "false"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.id").value(998877));

        // 删除歌单
        Mockito.when(neteaseAPIService.deletePlaylist(eq(998877L)))
                .thenReturn("{\"code\":200, \"message\":\"ok\"}");

        mockMvc.perform(post("/v3/playlist/delete")
                .param("id", "998877"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.code").value(200));
    }

    @Test
    @DisplayName("测试 /v3/artist 获取歌手热门歌曲与详情接口")
    public void testArtistEndpoint() throws Exception {
        com.wyy.models.dtos.ArtistAnalysisRespDTO respDTO = new com.wyy.models.dtos.ArtistAnalysisRespDTO();
        com.wyy.models.dtos.ArtistInfoDTO artistInfo = new com.wyy.models.dtos.ArtistInfoDTO();
        artistInfo.setId(6452L);
        artistInfo.setName("周杰伦");
        artistInfo.setCoverImgUrl("http://p1.music.126.net/jay.jpg");
        artistInfo.setBriefDesc("华语流行男歌手");

        TrackDTO track1 = new TrackDTO();
        track1.setId(186016L);
        track1.setName("晴天");
        track1.setArtists("周杰伦");
        track1.setAlbum("叶惠美");
        artistInfo.setSongs(Collections.singletonList(track1));
        respDTO.setArtist(artistInfo);
        respDTO.setStatus(200);

        Mockito.when(analysisService.analyzeArtist(eq(6452L))).thenReturn(respDTO);

        mockMvc.perform(get("/v3/artist").param("id", "6452"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.artist.name").value("周杰伦"))
                .andExpect(jsonPath("$.data.artist.songs[0].name").value("晴天"));
    }

    @Test
    @DisplayName("测试 /v3/stream/online: 跨域 OPTIONS 预检请求与 CORS 响应头注入")
    public void testOnlineStreamCorsHeaders() throws Exception {
        mockMvc.perform(options("/v3/stream/online"))
                .andExpect(status().isOk())
                .andExpect(header().string("Access-Control-Allow-Origin", "*"))
                .andExpect(header().string("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS"))
                .andExpect(header().string("Access-Control-Allow-Headers", "Range, Accept, Origin, Content-Type"));
    }

    @Test
    @DisplayName("测试 /v3/song/stats 与 comments: 沉浸模式红心数与评论接口")
    public void testSongStatsAndCommentsEndpoints() throws Exception {
        // 1. Mock 红心数与评论统计
        Mockito.when(neteaseAPIService.getSongRedCount(eq(186016L)))
                .thenReturn("{\"code\":200, \"data\":{\"count\":5201314}}");
        Mockito.when(neteaseAPIService.getSongComments(eq(186016L), eq(0), eq(1)))
                .thenReturn("{\"code\":200, \"total\":88888}");

        mockMvc.perform(get("/v3/song/stats").param("id", "186016"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.redCount").value(5201314))
                .andExpect(jsonPath("$.data.commentCount").value(88888));

        // 2. Mock 评论列表详情
        Mockito.when(neteaseAPIService.getSongComments(eq(186016L), eq(0), eq(20)))
                .thenReturn("{\"code\":200, \"total\":88888, \"hotComments\":[{\"content\":\"这首歌陪伴了我的整个青春\", \"likedCount\":999, \"user\":{\"nickname\":\"杰迷\"}}]}");

        mockMvc.perform(get("/v3/song/comments")
                .param("id", "186016")
                .param("offset", "0")
                .param("limit", "20"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.total").value(88888))
                .andExpect(jsonPath("$.data.hotComments[0].content").value("这首歌陪伴了我的整个青春"));
    }

    @Test
    @DisplayName("测试 /v3/stream: 传入 id=null 字符串与 historyId 时安全容错并正常流传输")
    public void testStreamAudioWithNullStringIdAndHistoryId() throws Exception {
        DownloadHistoryDAO.DownloadHistoryItem mockItem = new DownloadHistoryDAO.DownloadHistoryItem();
        mockItem.setId(88L);
        mockItem.setSongId(null);
        mockItem.setSongName("有没有人告诉你");
        mockItem.setFilePath("/media/music/陈楚生/陈楚生 - 有没有人告诉你.mp3");
        mockItem.setRelativePath("陈楚生/陈楚生 - 有没有人告诉你.mp3");

        Mockito.when(downloadHistoryDAO.getRecordById(eq(88L))).thenReturn(mockItem);

        mockMvc.perform(get("/v3/stream")
                .param("id", "null")
                .param("historyId", "88"))
                .andExpect(status().isOk());

        Mockito.verify(storageService, Mockito.atLeastOnce()).serveMedia(eq("陈楚生/陈楚生 - 有没有人告诉你.mp3"), any(), any());
    }

    @Test
    @DisplayName("测试 /v3/stream: 直接通过 path 参数播放本地音频")
    public void testStreamAudioWithPathParameter() throws Exception {
        mockMvc.perform(get("/v3/stream")
                .param("path", "陈楚生/陈楚生 - 有没有人告诉你.mp3"))
                .andExpect(status().isOk());

        Mockito.verify(storageService, Mockito.atLeastOnce()).serveMedia(eq("陈楚生/陈楚生 - 有没有人告诉你.mp3"), any(), any());
    }

    @Test
    @DisplayName("测试 /v3/scrobble: 成功提交网易云听歌打卡")
    public void testScrobbleEndpointSuccess() throws Exception {
        Mockito.when(analysisService.scrobbleTrack(eq(1393659632L), eq(200L), eq(180))).thenReturn(true);

        mockMvc.perform(post("/v3/scrobble")
                .param("songId", "1393659632")
                .param("sourceId", "200")
                .param("time", "180"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data").value(true));
    }

    @Test
    @DisplayName("测试 /v3/scrobble: 非网易云曲目 (songId 缺失或为负数) 绝不调用服务并安全返回 false")
    public void testScrobbleEndpointNonNeteaseTrack() throws Exception {
        mockMvc.perform(post("/v3/scrobble")
                .param("songId", "0")
                .param("time", "180"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data").value(false));

        Mockito.verify(analysisService, Mockito.never()).scrobbleTrack(any(), any(), any());
    }

    @Test
    @DisplayName("测试 /v3/song/lyric/candidates 与 /v3/song/lyric/select 候选查询、切换与清除")
    public void testLyricCandidatesAndSelectionEndpoints() throws Exception {
        com.wyy.models.dtos.DownloadHistoryItem local = new com.wyy.models.dtos.DownloadHistoryItem();
        local.setId(6375L);
        local.setSongId(401816903L);
        local.setSongName("给我一首歌的时间");
        local.setArtist("周杰伦");
        local.setLyricSource("kugou");
        Mockito.when(downloadHistoryDAO.findLocalFileBySongOrName(eq(401816903L), eq("给我一首歌的时间"), eq("周杰伦")))
                .thenReturn(local);
        Mockito.when(lyricPersistenceService.readPersistedLyric(eq(401816903L), eq(local)))
                .thenReturn(new com.wyy.service.LyricPersistenceService.LyricReadResult(false, "[00:18.97]雨淋湿了天空", "kugou"));

        com.wyy.service.OnlineLyricFallbackService.LyricCandidate cand =
                new com.wyy.service.OnlineLyricFallbackService.LyricCandidate(
                        "kugou:123", "kugou", "给我一首歌的时间", "周杰伦", 252917L, "官方推荐歌词",
                        "雨淋湿了天空", "[00:18.97]雨淋湿了天空", null);
        Mockito.when(onlineLyricFallbackService.searchCandidates(eq(401816903L), eq("给我一首歌的时间"), eq("周杰伦"), eq(253000L)))
                .thenReturn(Collections.singletonList(cand));

        mockMvc.perform(get("/v3/song/lyric/candidates")
                .param("id", "401816903")
                .param("name", "给我一首歌的时间")
                .param("artist", "周杰伦")
                .param("durationMs", "253000"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.currentLyricSource").value("kugou"))
                .andExpect(jsonPath("$.data.candidates[0].candidateId").value("kugou:123"));

        mockMvc.perform(post("/v3/song/lyric/select")
                .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                .content("{\"songId\":401816903,\"name\":\"给我一首歌的时间\",\"artist\":\"周杰伦\",\"action\":\"select\",\"lyric\":\"[00:18.97]雨淋湿了天空\",\"source\":\"manual\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.lyricSource").value("manual"));

        Mockito.verify(lyricPersistenceService).saveLyric(eq(401816903L), eq(local), eq("[00:18.97]雨淋湿了天空"), eq("manual"));

        mockMvc.perform(post("/v3/song/lyric/select")
                .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                .content("{\"songId\":401816903,\"name\":\"给我一首歌的时间\",\"artist\":\"周杰伦\",\"action\":\"clear\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.lyricSource").value("none"))
                .andExpect(jsonPath("$.data.lyric").value(""));

        Mockito.verify(lyricPersistenceService).clearLyric(eq(401816903L), eq(local));
    }
}
