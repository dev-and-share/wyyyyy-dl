package com.wyy.dao.impl;

import com.wyy.models.dtos.SkipRecordItem;
import com.wyy.models.dtos.SkipRecordReportReq;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.util.FileSystemUtils;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

@DisplayName("SqliteSkipRecordRepository tests")
public class SqliteSkipRecordRepositoryTest {

    private SqliteSkipRecordRepository repo;
    private Path tempDir;

    @BeforeEach
    public void setUp() throws Exception {
        tempDir = Files.createTempDirectory("sqlite_skip_records_test");
        repo = new SqliteSkipRecordRepository();
        ReflectionTestUtils.setField(repo, "downloadPath", tempDir.toAbsolutePath().toString());
        repo.init();
    }

    @AfterEach
    public void tearDown() throws Exception {
        if (tempDir != null && Files.exists(tempDir)) {
            FileSystemUtils.deleteRecursively(tempDir);
        }
    }

    @Test
    @DisplayName("Aggregates skip counts and computes running average skip position")
    public void testAggregateAndAverage() {
        SkipRecordReportReq first = new SkipRecordReportReq();
        first.setSongId("12345");
        first.setSongName("Song A");
        first.setArtist("Artist A");
        first.setSkipAtSec(10.0);
        first.setDurationSec(200.0);
        first.setSkippedAt(1000L);

        SkipRecordItem r1 = repo.recordSkip("user@example.com", first);
        assertNotNull(r1);
        assertEquals("ne:12345", r1.getTrackKey());
        assertEquals(1, r1.getSkipCount());
        assertEquals(10.0, r1.getAvgSkipAtSec(), 0.001);

        SkipRecordReportReq second = new SkipRecordReportReq();
        second.setSongId("12345");
        second.setSongName("Song A");
        second.setArtist("Artist A");
        second.setSourcePlaylistId("999");
        second.setSkipAtSec(20.0);
        second.setDurationSec(200.0);
        second.setSkippedAt(2000L);

        SkipRecordItem r2 = repo.recordSkip("user@example.com", second);
        assertNotNull(r2);
        assertEquals(2, r2.getSkipCount());
        assertEquals(15.0, r2.getAvgSkipAtSec(), 0.001);
        assertEquals(20.0, r2.getLastSkipAtSec(), 0.001);
        assertEquals(1000L, r2.getFirstSkippedAt());
        assertEquals(2000L, r2.getLastSkippedAt());
        assertEquals("999", r2.getSourcePlaylistId());
    }

    @Test
    @DisplayName("Isolates users, supports keyword/minCount filter, sorting, batch delete and clear")
    public void testFilterSortDeleteAndIsolation() {
        repo.recordSkip("u1@test.com", buildReq("1", "Rainy Day", "Alice", 8.0, 1000L));
        repo.recordSkip("u1@test.com", buildReq("1", "Rainy Day", "Alice", 12.0, 2000L));
        repo.recordSkip("u1@test.com", buildReq("1", "Rainy Day", "Alice", 16.0, 3000L));
        repo.recordSkip("u1@test.com", buildReq("2", "Sunny Night", "Bob", 5.0, 5000L));
        repo.recordSkip("u2@test.com", buildReq("3", "Other User", "Carol", 7.0, 6000L));

        assertEquals(2, repo.countRecords("u1@test.com", "", 1));
        assertEquals(4, repo.sumSkipCount("u1@test.com"));
        assertEquals(1, repo.countRecords("u2@test.com", "", 1));

        List<SkipRecordItem> byCount = repo.listRecords("u1@test.com", "", 1, "count", 50);
        assertEquals("ne:1", byCount.get(0).getTrackKey());

        List<SkipRecordItem> byRecent = repo.listRecords("u1@test.com", "", 1, "recent", 50);
        assertEquals("ne:2", byRecent.get(0).getTrackKey());

        List<SkipRecordItem> frequent = repo.listRecords("u1@test.com", "", 3, "count", 50);
        assertEquals(1, frequent.size());
        assertEquals("Rainy Day", frequent.get(0).getSongName());

        List<SkipRecordItem> searched = repo.listRecords("u1@test.com", "bob", 1, "count", 50);
        assertEquals(1, searched.size());
        assertEquals("Sunny Night", searched.get(0).getSongName());

        int deleted = repo.deleteByTrackKeys("u1@test.com", List.of("ne:1"));
        assertEquals(1, deleted);
        assertEquals(1, repo.countRecords("u1@test.com", "", 1));
        assertEquals(1, repo.countRecords("u2@test.com", "", 1));

        int cleared = repo.clearAll("u1@test.com");
        assertEquals(1, cleared);
        assertEquals(0, repo.countRecords("u1@test.com", "", 1));
        assertEquals(1, repo.countRecords("u2@test.com", "", 1));
    }

    private static SkipRecordReportReq buildReq(String id, String name, String artist, double skipAt, long ts) {
        SkipRecordReportReq req = new SkipRecordReportReq();
        req.setSongId(id);
        req.setSongName(name);
        req.setArtist(artist);
        req.setSkipAtSec(skipAt);
        req.setDurationSec(180.0);
        req.setSkippedAt(ts);
        return req;
    }
}
