package com.wyy.service;

import java.io.File;
import java.io.FileWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import com.wyy.dao.DownloadHistoryDAO;
import com.wyy.models.dtos.DownloadHistoryItem;

import static org.junit.jupiter.api.Assertions.*;

@DisplayName("📝 LyricPersistenceService 落盘读取与清除 flag 单元测试")
public class LyricPersistenceServiceTest {

    private Path tempDir;
    private Path externalDir;
    private DownloadHistoryDAO dao;
    private LyricPersistenceService service;

    @BeforeEach
    public void setUp() throws Exception {
        tempDir = Files.createTempDirectory("lyric_persist_main");
        externalDir = Files.createTempDirectory("lyric_persist_ext");

        dao = new DownloadHistoryDAO();
        ReflectionTestUtils.setField(dao, "downloadPath", tempDir.toAbsolutePath().toString());
        ReflectionTestUtils.setField(dao, "hostDownloadPath", tempDir.toAbsolutePath().toString());
        dao.init();

        service = new LyricPersistenceService();
        ReflectionTestUtils.setField(service, "downloadPath", tempDir.toAbsolutePath().toString());
        ReflectionTestUtils.setField(service, "externalContainerPath", externalDir.toAbsolutePath().toString());
        ReflectionTestUtils.setField(service, "downloadHistoryDAO", dao);
    }

    @AfterEach
    public void tearDown() {
        org.springframework.util.FileSystemUtils.deleteRecursively(tempDir.toFile());
        org.springframework.util.FileSystemUtils.deleteRecursively(externalDir.toFile());
    }

    @Test
    @DisplayName("可写曲库目录落盘同目录 .lrc 并持久化 lyric_source，清除后标为 none")
    public void testWritableSidecarSaveReadAndClear() throws Exception {
        File audio = tempDir.resolve("周杰伦 - 夜的第七章.mp3").toFile();
        try (FileWriter w = new FileWriter(audio)) { w.write("audio bytes"); }
        long histId = dao.addRecord(401078307L, "夜的第七章", "周杰伦", "依然范特西", audio.getAbsolutePath(), audio.length(), "lossless", "SUCCESS");
        DownloadHistoryItem item = dao.getRecordById(histId);

        String sampleLrc = "[00:00.00]作词：黄俊郎\n[00:10.00]1983年小巷 12月晴朗";
        assertTrue(service.saveLyric(401078307L, item, sampleLrc, "kugou"));

        Path sidecar = tempDir.resolve("周杰伦 - 夜的第七章.lrc");
        assertTrue(Files.exists(sidecar));
        assertEquals(sampleLrc, Files.readString(sidecar, StandardCharsets.UTF_8));
        assertEquals("kugou", dao.getRecordById(histId).getLyricSource());

        LyricPersistenceService.LyricReadResult read = service.readPersistedLyric(401078307L, dao.getRecordById(histId));
        assertTrue(read.hasValidLyric());
        assertEquals("kugou", read.getLyricSource());

        // Clear lyric -> sidecar deleted and DB lyric_source becomes 'none'
        assertTrue(service.clearLyric(401078307L, dao.getRecordById(histId)));
        assertFalse(Files.exists(sidecar));
        assertEquals("none", dao.getRecordById(histId).getLyricSource());

        LyricPersistenceService.LyricReadResult afterClear = service.readPersistedLyric(401078307L, dao.getRecordById(histId));
        assertTrue(afterClear.isCleared());
        assertFalse(afterClear.hasValidLyric());
    }

    @Test
    @DisplayName("只读外部曲库自动写至 .lyrics 覆盖目录并同步更新 lyric_source")
    public void testReadOnlyExternalLibraryOverridePersistence() throws Exception {
        File extAudio = externalDir.resolve("周杰伦 - .晴天.mp3").toFile();
        try (FileWriter w = new FileWriter(extAudio)) { w.write("external audio"); }
        long histId = dao.addRecord(401823313L, "晴天", "周杰伦", "叶惠美", extAudio.getAbsolutePath(), extAudio.length(), "exhigh", "SUCCESS");
        DownloadHistoryItem item = dao.getRecordById(histId);

        String sampleLrc = "[00:28.98]故事的小黄花\n[00:32.40]从出生那年就飘着";
        assertTrue(service.saveLyric(401823313L, item, sampleLrc, "manual"));

        // Must NOT write inside externalDir
        assertFalse(Files.exists(externalDir.resolve("周杰伦 - .晴天.lrc")));
        // Must write inside downloadPath/.lyrics/h_{id}.lrc
        Path overrideFile = tempDir.resolve(".lyrics").resolve("h_" + histId + ".lrc");
        assertTrue(Files.exists(overrideFile));
        assertEquals("manual", dao.getRecordById(histId).getLyricSource());

        LyricPersistenceService.LyricReadResult read = service.readPersistedLyric(401823313L, dao.getRecordById(histId));
        assertTrue(read.hasValidLyric());
        assertEquals("manual", read.getLyricSource());
        assertTrue(read.getLyric().contains("故事的小黄花"));
    }
}
