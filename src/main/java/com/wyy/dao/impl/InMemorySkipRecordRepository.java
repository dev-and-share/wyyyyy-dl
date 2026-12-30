package com.wyy.dao.impl;

import com.wyy.dao.ISkipRecordRepository;
import com.wyy.models.dtos.SkipRecordItem;
import com.wyy.models.dtos.SkipRecordReportReq;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Repository;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

/**
 * In-memory skip record repository used as fallback in DynamoDB serverless mode.
 */
@Repository("inMemorySkipRecordRepository")
@ConditionalOnProperty(name = "storage.type", havingValue = "dynamodb")
public class InMemorySkipRecordRepository implements ISkipRecordRepository {

    private final Map<String, Map<String, SkipRecordItem>> byUser = new HashMap<>();
    private final AtomicLong seq = new AtomicLong(1);

    @Override
    public synchronized SkipRecordItem recordSkip(String userEmail, SkipRecordReportReq req) {
        if (req == null) {
            return null;
        }
        String safeUser = AbstractJdbcSkipRecordRepository.normalizeUserEmail(userEmail);
        String songId = req.getSongId() != null ? req.getSongId().trim() : "";
        String songName = req.getSongName() != null ? req.getSongName().trim() : "";
        if (songName.isEmpty() && songId.isEmpty()) {
            return null;
        }
        if (songName.isEmpty()) {
            songName = "Unknown Track";
        }
        String artist = req.getArtist() != null ? req.getArtist().trim() : "";
        String trackKey = AbstractJdbcSkipRecordRepository.resolveCanonicalTrackKey(
                req.getTrackKey(), songId, songName, artist
        );
        double skipAtSec = req.getSkipAtSec() != null && req.getSkipAtSec() >= 0 ? req.getSkipAtSec() : 0.0;
        double durationSec = req.getDurationSec() != null && req.getDurationSec() >= 0 ? req.getDurationSec() : 0.0;
        long now = req.getSkippedAt() != null && req.getSkippedAt() > 0 ? req.getSkippedAt() : System.currentTimeMillis();

        Map<String, SkipRecordItem> userMap = byUser.computeIfAbsent(safeUser, k -> new HashMap<>());
        SkipRecordItem existing = userMap.get(trackKey);
        if (existing != null) {
            int oldCount = existing.getSkipCount() != null ? existing.getSkipCount() : 0;
            double oldAvg = existing.getAvgSkipAtSec() != null ? existing.getAvgSkipAtSec() : 0.0;
            int nextCount = oldCount + 1;
            existing.setSkipCount(nextCount);
            existing.setLastSkipAtSec(skipAtSec);
            existing.setAvgSkipAtSec(((oldAvg * oldCount) + skipAtSec) / nextCount);
            if (durationSec > 0) existing.setLastDurationSec(durationSec);
            existing.setLastSkippedAt(Math.max(existing.getLastSkippedAt() != null ? existing.getLastSkippedAt() : 0L, now));
            existing.setSongName(songName);
            existing.setArtist(artist);
            if (!songId.isEmpty()) existing.setSongId(songId);
            if (req.getAlbum() != null && !req.getAlbum().isBlank()) existing.setAlbum(req.getAlbum().trim());
            if (req.getCoverUrl() != null && !req.getCoverUrl().isBlank()) existing.setCoverUrl(req.getCoverUrl().trim());
            if (req.getFilePath() != null && !req.getFilePath().isBlank()) existing.setFilePath(req.getFilePath().trim());
            if (req.getSourcePlaylistId() != null && !req.getSourcePlaylistId().isBlank()) {
                existing.setSourcePlaylistId(req.getSourcePlaylistId().trim());
            }
            if (Boolean.TRUE.equals(req.getIsLocal())) existing.setIsLocal(true);
            return existing;
        }

        SkipRecordItem item = new SkipRecordItem();
        item.setId(seq.getAndIncrement());
        item.setUserEmail(safeUser);
        item.setTrackKey(trackKey);
        item.setSongId(songId);
        item.setSongName(songName);
        item.setArtist(artist);
        item.setAlbum(req.getAlbum() != null ? req.getAlbum().trim() : "");
        item.setCoverUrl(req.getCoverUrl() != null ? req.getCoverUrl().trim() : "");
        item.setIsLocal(Boolean.TRUE.equals(req.getIsLocal()));
        item.setFilePath(req.getFilePath() != null ? req.getFilePath().trim() : "");
        item.setSourcePlaylistId(req.getSourcePlaylistId() != null ? req.getSourcePlaylistId().trim() : "");
        item.setSkipCount(1);
        item.setLastSkipAtSec(skipAtSec);
        item.setAvgSkipAtSec(skipAtSec);
        item.setLastDurationSec(durationSec);
        item.setFirstSkippedAt(now);
        item.setLastSkippedAt(now);
        userMap.put(trackKey, item);
        return item;
    }

    @Override
    public synchronized List<SkipRecordItem> listRecords(String userEmail, String keyword, int minCount, String sort, int limit) {
        String safeUser = AbstractJdbcSkipRecordRepository.normalizeUserEmail(userEmail);
        int safeMin = Math.max(1, minCount);
        int safeLimit = Math.max(1, Math.min(500, limit));
        String kw = keyword != null ? keyword.trim().toLowerCase() : "";

        Map<String, SkipRecordItem> userMap = byUser.get(safeUser);
        if (userMap == null || userMap.isEmpty()) {
            return List.of();
        }
        List<SkipRecordItem> list = new ArrayList<>();
        for (SkipRecordItem item : userMap.values()) {
            if ((item.getSkipCount() != null ? item.getSkipCount() : 0) < safeMin) continue;
            if (!kw.isEmpty()) {
                String hay = (String.valueOf(item.getSongName()) + " " + String.valueOf(item.getArtist()) + " " + String.valueOf(item.getAlbum())).toLowerCase();
                if (!hay.contains(kw)) continue;
            }
            list.add(item);
        }
        Comparator<SkipRecordItem> comparator;
        if ("recent".equalsIgnoreCase(sort)) {
            comparator = Comparator.comparingLong((SkipRecordItem i) -> i.getLastSkippedAt() != null ? i.getLastSkippedAt() : 0L).reversed()
                    .thenComparingInt(i -> -(i.getSkipCount() != null ? i.getSkipCount() : 0));
        } else if ("avg_time".equalsIgnoreCase(sort)) {
            comparator = Comparator.comparingDouble((SkipRecordItem i) -> i.getAvgSkipAtSec() != null ? i.getAvgSkipAtSec() : 0.0)
                    .thenComparingInt(i -> -(i.getSkipCount() != null ? i.getSkipCount() : 0));
        } else {
            comparator = Comparator.comparingInt((SkipRecordItem i) -> i.getSkipCount() != null ? i.getSkipCount() : 0).reversed()
                    .thenComparingLong(i -> -(i.getLastSkippedAt() != null ? i.getLastSkippedAt() : 0L));
        }
        list.sort(comparator);
        return list.size() > safeLimit ? new ArrayList<>(list.subList(0, safeLimit)) : list;
    }

    @Override
    public synchronized int countRecords(String userEmail, String keyword, int minCount) {
        return listRecords(userEmail, keyword, minCount, "count", 500).size();
    }

    @Override
    public synchronized int sumSkipCount(String userEmail) {
        String safeUser = AbstractJdbcSkipRecordRepository.normalizeUserEmail(userEmail);
        Map<String, SkipRecordItem> userMap = byUser.get(safeUser);
        if (userMap == null) return 0;
        int sum = 0;
        for (SkipRecordItem item : userMap.values()) {
            sum += item.getSkipCount() != null ? item.getSkipCount() : 0;
        }
        return sum;
    }

    @Override
    public synchronized int deleteByTrackKeys(String userEmail, List<String> trackKeys) {
        if (trackKeys == null || trackKeys.isEmpty()) return 0;
        String safeUser = AbstractJdbcSkipRecordRepository.normalizeUserEmail(userEmail);
        Map<String, SkipRecordItem> userMap = byUser.get(safeUser);
        if (userMap == null) return 0;
        int deleted = 0;
        for (String key : trackKeys) {
            if (key != null && userMap.remove(key.trim()) != null) {
                deleted++;
            }
        }
        return deleted;
    }

    @Override
    public synchronized int clearAll(String userEmail) {
        String safeUser = AbstractJdbcSkipRecordRepository.normalizeUserEmail(userEmail);
        Map<String, SkipRecordItem> removed = byUser.remove(safeUser);
        return removed != null ? removed.size() : 0;
    }
}
