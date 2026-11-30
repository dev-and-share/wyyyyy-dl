package com.wyy.dao;

import java.io.File;
import java.io.FileWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import com.wyy.models.dtos.DownloadHistoryItem;
import com.wyy.models.dtos.FolderCheckDTO;
import com.wyy.models.dtos.FolderItemDTO;

import static org.junit.jupiter.api.Assertions.*;

@DisplayName("📥 下载历史记录与智能文件匹配 DAO 单元测试")
public class DownloadHistoryDAOTest {

    private DownloadHistoryDAO dao;
    private Path tempDir;

    @BeforeEach
    public void setUp() throws Exception {
        tempDir = Files.createTempDirectory("netease_test_download_dir");
        dao = new DownloadHistoryDAO();
        ReflectionTestUtils.setField(dao, "downloadPath", tempDir.toAbsolutePath().toString());
        ReflectionTestUtils.setField(dao, "hostDownloadPath", tempDir.toAbsolutePath().toString());
        dao.init();
    }

    @AfterEach
    public void tearDown() throws Exception {
        if (tempDir != null && Files.exists(tempDir)) {
            org.springframework.util.FileSystemUtils.deleteRecursively(tempDir);
        }
    }

    @Test
    @DisplayName("测试保存记录与基础查询")
    public void testAddAndGetRecord() throws Exception {
        File mockMusic = new File(tempDir.toFile(), "张宇 - 用心良苦.mp3");
        try (FileWriter writer = new FileWriter(mockMusic)) {
            writer.write("dummy audio content");
        }

        long id = dao.addRecord(326696L, "用心良苦", "张宇", "男人的好", mockMusic.getAbsolutePath(), mockMusic.length(), "lossless", "SUCCESS");
        assertTrue(id > 0, "插入记录返回的数据库 ID 应大于 0");

        DownloadHistoryItem item = dao.getRecordById(id);
        assertNotNull(item, "查询出的历史记录不应为 null");
        assertEquals("用心良苦", item.getSongName());
        assertEquals("张宇", item.getArtist());
        assertTrue(item.getFileExists(), "物理文件应当存在");
    }

    @Test
    @DisplayName("测试智能跨专辑比对逻辑 (以《用心良苦》为例)")
    public void testSmartMatchBySongNameAndArtist() throws Exception {
        File mockMusic = new File(tempDir.toFile(), "用心良苦.mp3");
        try (FileWriter writer = new FileWriter(mockMusic)) {
            writer.write("audio data payload");
        }
        dao.addRecord(326696L, "用心良苦", "张宇", "男人的好", mockMusic.getAbsolutePath(), mockMusic.length(), "lossless", "SUCCESS");

        DownloadHistoryItem matched = dao.findLocalFileBySongOrName(1975924437L, "用心良苦", "张宇");
        
        assertNotNull(matched, "即使 songId 不同，智能比对也应成功查找到本地文件");
        assertEquals("用心良苦", matched.getSongName());
        assertTrue(matched.getFileExists(), "命中文件物理上应当存在");
    }

    @Test
    @DisplayName("测试防止歌名子串误匹配 (如王菲《我爱你》绝不应匹配萧亚轩《我爱你那么多》)")
    public void testPreventSubstringFalsePositiveMatching() throws Exception {
        File elvaSong = new File(tempDir.toFile(), "我爱你那么多.mp3");
        try (FileWriter writer = new FileWriter(elvaSong)) {
            writer.write("audio data payload");
        }
        dao.addRecord(88801L, "我爱你那么多", "萧亚轩", "红蔷薇", elvaSong.getAbsolutePath(), elvaSong.length(), "lossless", "SUCCESS");

        // 1. 测试王菲的《我爱你》，绝不能命中萧亚轩的《我爱你那么多》
        DownloadHistoryItem fayeResult = dao.findLocalFileBySongOrName(999901L, "我爱你", "王菲");
        assertNull(fayeResult, "王菲的《我爱你》绝不应该误匹配到萧亚轩的《我爱你那么多》");

        // 2. 测试王菲的《我爱你 (电影原声版)》，在录入王菲《我爱你》后应当精准跨版本命中
        File fayeSong = new File(tempDir.toFile(), "我爱你.mp3");
        try (FileWriter writer = new FileWriter(fayeSong)) {
            writer.write("audio data payload faye");
        }
        dao.addRecord(88802L, "我爱你", "王菲", "将爱", fayeSong.getAbsolutePath(), fayeSong.length(), "lossless", "SUCCESS");

        DownloadHistoryItem fayeMatched = dao.findLocalFileBySongOrName(999902L, "我爱你 (电影原声版)", "王菲");
        assertNotNull(fayeMatched, "王菲《我爱你 (电影原声版)》应当精准匹配到本地王菲的《我爱你》");
        assertEquals("我爱你", fayeMatched.getSongName());
    }

    @Test
    @DisplayName("测试 Raw JSON 扩展存储与获取")
    public void testRawJsonStorage() {
        long id = dao.addRecord(1001L, "测试歌曲", "测试歌手", "测试专辑", "test.mp3", 1024L, "standard", "SUCCESS");
        String jsonPayload = "{\"songId\":1001, \"bitrate\":320000}";

        dao.saveRawJson(id, jsonPayload);
        String fetchedJson = dao.getRawJson(id);

        assertEquals(jsonPayload, fetchedJson, "读取到的 Raw JSON 应与保存一致");
    }

    @Test
    @DisplayName("测试缺少物理文件时的过滤器比对")
    public void testMissingFileFilter() {
        dao.addRecord(9999L, "不存在的歌", "匿名", "未知", "/invalid/path/non_exist.mp3", 0L, "standard", "SUCCESS");

        DownloadHistoryItem matched = dao.findLocalFileBySongOrName(9999L, "不存在的歌", "匿名");
        assertNull(matched, "当物理文件不存在时，不应命中为本地可播放路径");
    }

    @Test
    @DisplayName("测试 .env 多路径外部曲库递归扫描与索引录入")
    public void testScanExternalLibraries() throws Exception {
        File subDir = new File(tempDir.toFile(), "官方曲库");
        subDir.mkdirs();
        File externalAudio = new File(subDir, "张学友 - 吻别.mp3");
        try (FileWriter writer = new FileWriter(externalAudio)) {
            writer.write("dummy audio stream");
        }

        ReflectionTestUtils.setField(dao, "externalLibraryPaths", tempDir.toAbsolutePath().toString());

        Map<String, Object> result = dao.scanExternalLibraries();
        assertNotNull(result);
        assertTrue((int) result.get("scannedFiles") >= 1, "扫描到的文件数应当大于等于 1");
        assertTrue((int) result.get("addedCount") >= 1, "成功录入数据库的新索引数应当大于等于 1");

        DownloadHistoryItem item = dao.findLocalFileBySongOrName(null, "吻别", "张学友");
        assertNotNull(item, "智能比对应当成功命中扫描录入的《吻别》");
        assertEquals("吻别", item.getSongName());
    }

    @Test
    @DisplayName("测试旧版宿主机外部曲库路径可映射到容器挂载路径")
    public void testResolveLegacyExternalLibraryPath() throws Exception {
        File containerRoot = new File(tempDir.toFile(), "external");
        File albumDir = new File(containerRoot, "CloudMusic");
        albumDir.mkdirs();
        File externalAudio = new File(albumDir, "张学友 - 吻别.mp3");
        try (FileWriter writer = new FileWriter(externalAudio)) {
            writer.write("dummy audio stream");
        }

        ReflectionTestUtils.setField(dao, "externalLibraryHostPath", "/mock/user/Music");
        ReflectionTestUtils.setField(dao, "externalLibraryContainerPath", containerRoot.getAbsolutePath());

        File resolved = dao.resolveFile("/mock/user/Music/CloudMusic/张学友 - 吻别.mp3");
        assertEquals(externalAudio.getCanonicalPath(), resolved.getCanonicalPath());
        assertTrue(resolved.exists(), "旧版宿主机绝对路径应能访问到容器挂载的音频文件");
    }

    @Test
    @DisplayName("测试批量查询记录 getRecordsByIds 与 getRecordsBySongIds")
    public void testBatchQueryRecords() throws Exception {
        File mockMusic1 = new File(tempDir.toFile(), "song1.mp3");
        File mockMusic2 = new File(tempDir.toFile(), "song2.mp3");
        try (FileWriter w = new FileWriter(mockMusic1)) { w.write("1"); }
        try (FileWriter w = new FileWriter(mockMusic2)) { w.write("2"); }

        long id1 = dao.addRecord(101L, "歌曲1", "歌手1", "专辑1", mockMusic1.getAbsolutePath(), mockMusic1.length(), "lossless", "SUCCESS");
        long id2 = dao.addRecord(102L, "歌曲2", "歌手2", "专辑2", mockMusic2.getAbsolutePath(), mockMusic2.length(), "lossless", "SUCCESS");

        java.util.List<DownloadHistoryItem> byIds = dao.getRecordsByIds(java.util.Arrays.asList(id1, id2));
        assertEquals(2, byIds.size());

        java.util.List<DownloadHistoryItem> bySongIds = dao.getRecordsBySongIds(java.util.Arrays.asList(101L, 102L));
        assertEquals(2, bySongIds.size());
    }

    @Test
    @DisplayName("测试 toHostPath 对外部曲库与主下载路径的精准映射与隔离")
    public void testToHostPathExternalVsDownload() throws Exception {
        File containerExtRoot = new File(tempDir.toFile(), "external_container");
        File musicExtDir = new File(containerExtRoot, "CloudMusic");
        musicExtDir.mkdirs();
        File extAudio = new File(musicExtDir, "RobTop - MenuLoop.mp3");
        try (FileWriter w = new FileWriter(extAudio)) { w.write("external audio"); }

        ReflectionTestUtils.setField(dao, "externalLibraryHostPath", "/Users/testuser/Music");
        ReflectionTestUtils.setField(dao, "externalLibraryContainerPath", containerExtRoot.getAbsolutePath());
        ReflectionTestUtils.setField(dao, "hostDownloadPath", "/Users/testuser/Downloads/fast_sr");

        // 1. 外部曲库文件应准确映射至宿主机 Music 目录，绝对不能拼接 Downloads/fast_sr
        String hostExtPath = dao.toHostPath(extAudio);
        assertEquals(new File("/Users/testuser/Music/CloudMusic/RobTop - MenuLoop.mp3").getPath(), hostExtPath);
        assertFalse(hostExtPath.contains("Downloads/fast_sr"), "外部曲库宿主机路径绝不能包含 hostDownloadPath");

        // 2. 主下载目录文件应映射至 hostDownloadPath
        File localAudio = new File(tempDir.toFile(), "周杰伦 - 晴天.flac");
        try (FileWriter w = new FileWriter(localAudio)) { w.write("local audio"); }
        String hostLocalPath = dao.toHostPath(localAudio);
        assertEquals(new File("/Users/testuser/Downloads/fast_sr/周杰伦 - 晴天.flac").getPath(), hostLocalPath);
    }

    @Test
    @DisplayName("测试 resolveFile 容错解析错误嵌套的外部路径")
    public void testResolveCorruptedNestedPath() throws Exception {
        File containerExtRoot = new File(tempDir.toFile(), "external");
        File albumDir = new File(containerExtRoot, "Cloud");
        albumDir.mkdirs();
        File audio = new File(albumDir, "test.mp3");
        try (FileWriter w = new FileWriter(audio)) { w.write("test"); }

        ReflectionTestUtils.setField(dao, "externalLibraryHostPath", "/Users/testuser/Music");
        ReflectionTestUtils.setField(dao, "externalLibraryContainerPath", containerExtRoot.getAbsolutePath());
        ReflectionTestUtils.setField(dao, "hostDownloadPath", "/Users/testuser/Downloads/fast_sr");

        // 模拟错误嵌套路径: /Users/testuser/Downloads/fast_sr + containerExtRoot + /Cloud/test.mp3
        String corruptedPath = "/Users/testuser/Downloads/fast_sr" + containerExtRoot.getAbsolutePath() + "/Cloud/test.mp3";
        File resolved = dao.resolveFile(corruptedPath);
        assertEquals(audio.getCanonicalPath(), resolved.getCanonicalPath());
        assertTrue(resolved.exists(), "容错机制应当成功定位到底层真实物理文件");
    }

    @Test
    @DisplayName("测试 getMissingRecords 与 cleanMissingRecords")
    public void testGetAndCleanMissingRecords() throws Exception {
        File validFile = new File(tempDir.toFile(), "valid.mp3");
        try (FileWriter w = new FileWriter(validFile)) { w.write("valid data 1234567890"); }

        dao.addRecord(2001L, "存在歌曲", "歌手A", "专辑A", validFile.getAbsolutePath(), validFile.length(), "lossless", "SUCCESS");
        dao.addRecord(2002L, "缺失歌曲1", "歌手B", "专辑B", "/non/exist/file1.mp3", 0L, "lossless", "SUCCESS");
        dao.addRecord(2003L, "缺失歌曲2", "歌手C", "专辑C", "", 0L, "lossless", "SUCCESS");

        java.util.List<DownloadHistoryItem> missing = dao.getMissingRecords();
        assertEquals(2, missing.size(), "应当准确筛选出 2 首物理文件不存在的记录");

        int cleaned = dao.cleanMissingRecords();
        assertEquals(2, cleaned, "应当成功清理 2 首缺失记录");

        java.util.List<DownloadHistoryItem> remainingMissing = dao.getMissingRecords();
        assertEquals(0, remainingMissing.size(), "清理后缺失记录应当为 0");
    }

    @Test
    @DisplayName("测试 getNonMp3Records 与 cleanNonMp3Records")
    public void testGetAndCleanNonMp3Records() throws Exception {
        dao.addRecord(3001L, "MP3歌曲", "歌手A", "专辑A", "song.mp3", 1000L, "standard", "SUCCESS");
        dao.addRecord(3002L, "FLAC歌曲", "歌手B", "专辑B", "song.flac", 2000L, "lossless", "SUCCESS");
        dao.addRecord(3003L, "M4A歌曲", "歌手C", "专辑C", "song.m4a", 1500L, "standard", "SUCCESS");

        java.util.List<DownloadHistoryItem> nonMp3 = dao.getNonMp3Records();
        assertEquals(2, nonMp3.size(), "应当准确筛选出 2 首非 MP3 格式记录");

        int cleaned = dao.cleanNonMp3Records();
        assertEquals(2, cleaned, "应当成功清理 2 首非 MP3 记录");

        java.util.List<DownloadHistoryItem> remaining = dao.getNonMp3Records();
        assertEquals(0, remaining.size(), "清理后非 MP3 记录应当为 0");
    }

    @Test
    @DisplayName("测试 .musicignore 忽略机制在扫描与浏览中生效")
    public void testMusicIgnoreDirectory() throws Exception {
        File normalDir = new File(tempDir.toFile(), "正常专辑");
        normalDir.mkdirs();
        File ignoredDir = new File(tempDir.toFile(), "忽略目录");
        ignoredDir.mkdirs();

        File song1 = new File(normalDir, "正常歌曲.mp3");
        try (FileWriter w = new FileWriter(song1)) { w.write("song1"); }

        File song2 = new File(ignoredDir, "被忽略的歌曲.mp3");
        try (FileWriter w = new FileWriter(song2)) { w.write("song2"); }

        File ignoreMarker = new File(ignoredDir, ".musicignore");
        try (FileWriter w = new FileWriter(ignoreMarker)) { w.write(""); }

        ReflectionTestUtils.setField(dao, "externalLibraryPaths", tempDir.toAbsolutePath().toString());
        Map<String, Object> scanRes = dao.scanExternalLibraries();
        assertEquals(1, scanRes.get("scannedFiles"), "扫描应当自动跳过带 .musicignore 标记的目录，仅扫描到 1 首歌曲");

        java.util.List<FolderItemDTO> contents = dao.listFolderContents(tempDir.toAbsolutePath().toString());
        assertEquals(1, contents.size(), "目录浏览应当过滤掉 .musicignore 目录");
        assertEquals("正常专辑", contents.get(0).getName());

        java.util.List<DownloadHistoryItem> tracks = dao.getFolderTracks(tempDir.toAbsolutePath().toString(), true);
        assertEquals(1, tracks.size(), "递归抓取曲目也应自动跳过 .musicignore 目录");
        assertEquals("正常歌曲", tracks.get(0).getSongName());
    }

    @Test
    @DisplayName("测试指摘 #7: JDBC getStats 统计字段对齐契约 (totalCount / missingCount / nonMp3Count)")
    public void testJdbcStatsContract() throws Exception {
        File audio = new File(tempDir.toFile(), "测试.flac");
        try (FileWriter w = new FileWriter(audio)) { w.write("flac audio payload"); }

        dao.addRecord(5001L, "存在歌曲", "歌手1", "专辑1", audio.getAbsolutePath(), audio.length(), "lossless", "SUCCESS");
        dao.addRecord(5002L, "丢失歌曲", "歌手2", "专辑2", "/non/existent/missing.mp3", 0L, "standard", "SUCCESS");

        Map<String, Object> stats = dao.getStats();
        assertNotNull(stats);
        assertEquals(2L, stats.get("total"), "total 应为 2");
        assertEquals(2L, stats.get("totalCount"), "指摘 #7: totalCount 必须对齐前端展示字段");
        assertEquals(2L, stats.get("totalTracks"), "totalTracks 兼容旧字段");
        assertEquals(2L, stats.get("successTotal"), "successTotal 必须存在");
        assertEquals(1, stats.get("missingCount"), "指摘 #7: missingCount 必须准确识别出 1 首丢失");
        assertEquals(1, stats.get("nonMp3Count"), "指摘 #7: nonMp3Count 必须准确识别出 1 首 flac 非 mp3");
    }

    @Test
    @DisplayName("测试智能跨版本/跨ID本地标记与优先本地机制 (markLocalStatusBatch)")
    public void testMarkLocalStatusBatchCrossVersion() throws Exception {
        File audio = new File(tempDir.toFile(), "莫文蔚 - 电台情歌.mp3");
        try (FileWriter w = new FileWriter(audio)) { w.write("mock mp3 content"); }

        // 本地只下载了原版 ID 277822
        dao.addRecord(277822L, "电台情歌", "莫文蔚", "做自己", audio.getAbsolutePath(), audio.length(), "lossless", "SUCCESS");

        // 歌单中出现两首：一首是原版 277822，另一首是精选集版 27937432 (不同 ID)
        com.wyy.models.dtos.TrackDTO track1 = new com.wyy.models.dtos.TrackDTO();
        track1.setId(27937432L);
        track1.setName("电台情歌");
        track1.setArtists("莫文蔚");

        com.wyy.models.dtos.TrackDTO track2 = new com.wyy.models.dtos.TrackDTO();
        track2.setId(277822L);
        track2.setName("电台情歌");
        track2.setArtists("莫文蔚");

        java.util.List<com.wyy.models.dtos.TrackDTO> batch = java.util.Arrays.asList(track1, track2);
        dao.markLocalStatusBatch(batch);

        assertTrue(track2.getIsLocal(), "原版 ID 应精准按 songId 命中本地");
        assertTrue(track1.getIsLocal(), "跨版本不同 ID 的同名同歌手曲目应成功被优先本地机制标记为 isLocal=true");
    }

    @Test
    @DisplayName("测试 source 音源标识与 isMusicFree 判断")
    public void testSourceFlagAndIsMusicFree() throws Exception {
        File audio1 = new File(tempDir.toFile(), "网易云歌曲.mp3");
        try (FileWriter w = new FileWriter(audio1)) { w.write("mock audio"); }
        long id1 = dao.addRecord(1001L, "网易云歌曲", "歌手A", "专辑A", audio1.getAbsolutePath(), audio1.length(), "lossless", "SUCCESS");

        File audio2 = new File(tempDir.toFile(), "第三方歌曲.mp3");
        try (FileWriter w = new FileWriter(audio2)) { w.write("mock audio 2"); }
        long id2 = dao.addRecord(2002L, "第三方歌曲", "歌手B", "专辑B", audio2.getAbsolutePath(), audio2.length(), "standard", "SUCCESS", "musicfree");

        DownloadHistoryItem item1 = dao.getRecordById(id1);
        assertNotNull(item1);
        assertEquals("netease", item1.getSource());
        assertFalse(item1.isMusicFree());

        DownloadHistoryItem item2 = dao.getRecordById(id2);
        assertNotNull(item2);
        assertEquals("musicfree", item2.getSource());
        assertTrue(item2.isMusicFree());
    }

    @Test
    @DisplayName("测试多版本本地文件竞争择优匹配 (优先选择最高音质 FLAC 无损版本)")
    public void testBestQualityRankingForMultipleVersions() throws Exception {
        // 模拟本地存在周杰伦《星晴》的两个版本：一个低码率 MP3 (128k)，一个高品质 FLAC (无损)
        File mp3File = new File(tempDir.toFile(), "周杰伦 - 星晴.mp3");
        try (FileWriter w = new FileWriter(mp3File)) { w.write("small mp3 file 3MB"); }
        dao.addRecord(101L, "星晴", "周杰伦", "Jay", mp3File.getAbsolutePath(), 3 * 1024 * 1024L, "standard", "SUCCESS");

        File flacFile = new File(tempDir.toFile(), "周杰伦 - 星晴 (无损珍藏).flac");
        try (FileWriter w = new FileWriter(flacFile)) { w.write("high-res flac lossless audio 30MB"); }
        dao.addRecord(101L, "星晴", "周杰伦", "Jay 同名专辑", flacFile.getAbsolutePath(), 30 * 1024 * 1024L, "lossless", "SUCCESS");

        // 1. 通过 songId 查询，必须择优命中 flacFile
        DownloadHistoryItem bestById = dao.findLocalFileBySongId(101L);
        assertNotNull(bestById);
        assertEquals(flacFile.getAbsolutePath(), bestById.getFilePath(), "同 songId 存在多个版本时，应优先命中最高音质的 FLAC 文件");
        assertEquals("lossless", bestById.getQuality());

        // 2. 通过跨专辑歌名+歌手比对，必须择优命中 flacFile
        DownloadHistoryItem bestByName = dao.findLocalFileBySongOrName(999999L, "星晴", "周杰伦");
        assertNotNull(bestByName);
        assertEquals(flacFile.getAbsolutePath(), bestByName.getFilePath(), "跨专辑比对存在多个版本时，应优先命中最高音质的 FLAC 文件");
    }

    @Test
    @DisplayName("测试批量标记本地状态时自动补全云端缺失的歌手与专辑 (未知歌手自动修复)")
    public void testBatchMarkLocalFillsMissingArtistAndAlbum() throws Exception {
        File audio = new File(tempDir.toFile(), "周杰伦 - 说好的幸福呢.mp3");
        try (FileWriter w = new FileWriter(audio)) { w.write("audio payload"); }
        dao.addRecord(407327564L, "说好的幸福呢", "周杰伦", "魔杰座", audio.getAbsolutePath(), audio.length(), "exhigh", "SUCCESS");

        // 云端歌单拉取出的云盘歌曲：歌手缺失或为未知歌手
        com.wyy.models.dtos.TrackDTO track = new com.wyy.models.dtos.TrackDTO();
        track.setId(407327564L);
        track.setName("说好的幸福呢");
        track.setArtists(null); // 缺失
        track.setAlbum(null);

        dao.markLocalStatusBatch(java.util.Collections.singletonList(track));

        assertTrue(track.getIsLocal(), "应被标记为本地音轨");
        assertEquals("周杰伦", track.getArtists(), "本地数据库中存在真实歌手时，应自动补齐歌手信息");
        assertEquals("魔杰座", track.getAlbum(), "本地数据库中存在真实专辑时，应自动补齐专辑信息");
    }

    @Test
    @DisplayName("测试文件名带前导点号/特殊符号时智能清洗")
    public void testCleanTrackTitleLeadingDot() throws Exception {
        File fileWithDot = new File(tempDir.toFile(), "周杰伦 - .说好的幸福呢.mp3");
        try (FileWriter w = new FileWriter(fileWithDot)) { w.write("fake mp3 header"); }
        com.wyy.utils.TagUtils.TagInfo tag = com.wyy.utils.TagUtils.readTags(fileWithDot);

        assertNotNull(tag);
        assertEquals("说好的幸福呢", tag.getTitle(), "歌曲名前导点号应被自动清除");
        assertEquals("周杰伦", tag.getArtist(), "歌手应被正确解析为周杰伦");
    }

    @Test
    @DisplayName("Artist alias and folder path matching for external library tracks without songId")
    public void testArtistAliasAndFolderPathMatching() throws Exception {
        Path artistDir = tempDir.resolve("周杰伦").resolve("2008.10-魔杰座");
        Files.createDirectories(artistDir);
        File extFile = artistDir.resolve("周杰伦 - .给我一首歌的时间.mp3").toFile();
        try (FileWriter w = new FileWriter(extFile)) {
            w.write("external mp3 payload");
        }
        // External library scan record with null songId and generic/empty artist tag
        dao.addRecord(null, "给我一首歌的时间", "未知歌手", "魔杰座", extFile.getAbsolutePath(), extFile.length(), "exhigh", "SUCCESS");

        // 1. Batch marking with English alias "Jay Chou" must hit via folder path + alias expansion
        com.wyy.models.dtos.TrackDTO track = new com.wyy.models.dtos.TrackDTO();
        track.setId(401816903L);
        track.setName("给我一首歌的时间");
        track.setArtists("Jay Chou");
        dao.markLocalStatusBatch(java.util.Collections.singletonList(track));
        assertTrue(Boolean.TRUE.equals(track.getIsLocal()), "Track with Jay Chou alias should match local 周杰伦 folder");

        // 2. findLocalFileBySongOrName must match and auto-bind songId
        DownloadHistoryItem matched = dao.findLocalFileBySongOrName(401816903L, "给我一首歌的时间", "Jay Chou");
        assertNotNull(matched);
        assertEquals(extFile.getAbsolutePath(), matched.getFilePath());
        assertEquals(401816903L, matched.getSongId());
    }

    @Test
    @DisplayName("Live versions are deprioritized below studio versions when multiple versions exist")
    public void testLiveVersionDeprioritizedWhenMultipleVersionsExist() throws Exception {
        Path studioFile = tempDir.resolve("周杰伦 - 给我一首歌的时间.mp3");
        Path liveFile = tempDir.resolve("周杰伦;蔡依林 - 给我一首歌的时间(live).flac");
        try (FileWriter w = new FileWriter(studioFile.toFile())) { w.write("studio mp3"); }
        try (FileWriter w = new FileWriter(liveFile.toFile())) { w.write("live lossless concert flac"); }

        dao.addRecord(null, "给我一首歌的时间", "周杰伦", "魔杰座", studioFile.toString(), 10_000_000L, "exhigh", "SUCCESS");
        dao.addRecord(401816903L, "给我一首歌的时间(live)", "周杰伦", "超时代演唱会", liveFile.toString(), 30_000_000L, "lossless", "SUCCESS");

        // 1. Default query without 'live' must pick studio version over larger/lossless live version
        DownloadHistoryItem studioPreferred = dao.findLocalFileBySongOrName(401816903L, "给我一首歌的时间", "周杰伦");
        assertNotNull(studioPreferred);
        assertEquals(studioFile.toString(), studioPreferred.getFilePath());

        // 2. findLocalFileBySongId (without track name) must also prefer non-live once both share songId
        DownloadHistoryItem byIdPreferred = dao.findLocalFileBySongId(401816903L);
        assertNotNull(byIdPreferred);
        assertEquals(studioFile.toString(), byIdPreferred.getFilePath());

        // 3. Explicit query for '(live)' must prefer the live version
        DownloadHistoryItem explicitLive = dao.findLocalFileBySongOrName(401816903L, "给我一首歌的时间(live)", "周杰伦");
        assertNotNull(explicitLive);
        assertEquals(liveFile.toString(), explicitLive.getFilePath());
    }
}

