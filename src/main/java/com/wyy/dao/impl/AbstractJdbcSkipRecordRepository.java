package com.wyy.dao.impl;

import com.wyy.dao.ISkipRecordRepository;
import com.wyy.models.dtos.SkipRecordItem;
import com.wyy.models.dtos.SkipRecordReportReq;
import jakarta.annotation.PostConstruct;
import lombok.extern.slf4j.Slf4j;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Shared JDBC implementation for manual skip records across SQLite and PostgreSQL.
 */
@Slf4j
public abstract class AbstractJdbcSkipRecordRepository implements ISkipRecordRepository {

    private static final int MAX_NAME_LEN = 512;
    private static final int MAX_ID_LEN = 255;
    private static final int MAX_KEY_LEN = 512;
    private static final int MAX_URL_LEN = 2048;
    private static final int MAX_LIMIT = 500;
    private static final Pattern NUMERIC_ID_PATTERN = Pattern.compile("^\\d+$");

    protected abstract Connection getConnection() throws SQLException;

    protected abstract String getAutoIncrementPkSql();

    protected void prepareConnection(Connection conn) throws SQLException {
        // Default no-op; SQLite subclass sets busy_timeout to avoid lock contention.
    }

    @PostConstruct
    public void init() {
        String createTableSql = "CREATE TABLE IF NOT EXISTS skip_records (" +
                getAutoIncrementPkSql() + ", " +
                "user_email VARCHAR(255) NOT NULL DEFAULT 'default_admin', " +
                "track_key VARCHAR(512) NOT NULL, " +
                "song_id VARCHAR(255) DEFAULT '', " +
                "song_name VARCHAR(512) NOT NULL, " +
                "artist VARCHAR(512) DEFAULT '', " +
                "album VARCHAR(512) DEFAULT '', " +
                "cover_url TEXT DEFAULT '', " +
                "is_local INTEGER NOT NULL DEFAULT 0, " +
                "file_path TEXT DEFAULT '', " +
                "source_playlist_id VARCHAR(128) DEFAULT '', " +
                "skip_count INTEGER NOT NULL DEFAULT 1, " +
                "last_skip_at_sec DOUBLE PRECISION DEFAULT 0, " +
                "avg_skip_at_sec DOUBLE PRECISION DEFAULT 0, " +
                "last_duration_sec DOUBLE PRECISION DEFAULT 0, " +
                "first_skipped_at BIGINT NOT NULL, " +
                "last_skipped_at BIGINT NOT NULL, " +
                "UNIQUE(user_email, track_key)" +
                ")";
        String createIndexSql = "CREATE INDEX IF NOT EXISTS idx_skip_records_user_count " +
                "ON skip_records (user_email, skip_count DESC, last_skipped_at DESC)";
        try (Connection conn = getConnection();
             Statement stmt = conn.createStatement()) {
            prepareConnection(conn);
            stmt.executeUpdate(createTableSql);
            stmt.executeUpdate(createIndexSql);
            log.info("[SkipRecords] Table initialized");
        } catch (Exception e) {
            log.error("[SkipRecords] Failed to initialize table", e);
        }
    }

    @Override
    public synchronized SkipRecordItem recordSkip(String userEmail, SkipRecordReportReq req) {
        if (req == null) {
            return null;
        }
        String safeUser = normalizeUserEmail(userEmail);
        String songId = sanitize(req.getSongId(), MAX_ID_LEN);
        String songName = sanitize(req.getSongName(), MAX_NAME_LEN);
        if (songName.isEmpty() && songId.isEmpty()) {
            return null;
        }
        if (songName.isEmpty()) {
            songName = "Unknown Track";
        }
        String artist = sanitize(req.getArtist(), MAX_NAME_LEN);
        String album = sanitize(req.getAlbum(), MAX_NAME_LEN);
        String coverUrl = sanitize(req.getCoverUrl(), MAX_URL_LEN);
        String filePath = sanitize(req.getFilePath(), MAX_URL_LEN);
        String sourcePlaylistId = sanitize(req.getSourcePlaylistId(), 128);
        boolean isLocal = Boolean.TRUE.equals(req.getIsLocal());
        double skipAtSec = safeDouble(req.getSkipAtSec());
        double durationSec = safeDouble(req.getDurationSec());
        long now = (req.getSkippedAt() != null && req.getSkippedAt() > 0) ? req.getSkippedAt() : System.currentTimeMillis();
        String trackKey = resolveCanonicalTrackKey(req.getTrackKey(), songId, songName, artist);

        try (Connection conn = getConnection()) {
            prepareConnection(conn);
            SkipRecordItem existing = findByUserAndKey(conn, safeUser, trackKey);
            if (existing != null) {
                int oldCount = existing.getSkipCount() != null ? existing.getSkipCount() : 0;
                double oldAvg = existing.getAvgSkipAtSec() != null ? existing.getAvgSkipAtSec() : 0.0;
                int nextCount = oldCount + 1;
                double nextAvg = ((oldAvg * oldCount) + skipAtSec) / nextCount;
                long firstSkipped = existing.getFirstSkippedAt() != null && existing.getFirstSkippedAt() > 0
                        ? Math.min(existing.getFirstSkippedAt(), now)
                        : now;
                long lastSkipped = Math.max(existing.getLastSkippedAt() != null ? existing.getLastSkippedAt() : 0L, now);

                String mergedSongId = !songId.isEmpty() ? songId : safeStr(existing.getSongId());
                String mergedAlbum = !album.isEmpty() ? album : safeStr(existing.getAlbum());
                String mergedCover = !coverUrl.isEmpty() ? coverUrl : safeStr(existing.getCoverUrl());
                String mergedFilePath = !filePath.isEmpty() ? filePath : safeStr(existing.getFilePath());
                String mergedSourcePl = !sourcePlaylistId.isEmpty() ? sourcePlaylistId : safeStr(existing.getSourcePlaylistId());
                boolean mergedIsLocal = isLocal || Boolean.TRUE.equals(existing.getIsLocal());
                double mergedDuration = durationSec > 0 ? durationSec : safeDouble(existing.getLastDurationSec());

                String updateSql = "UPDATE skip_records SET " +
                        "song_id = ?, song_name = ?, artist = ?, album = ?, cover_url = ?, " +
                        "is_local = ?, file_path = ?, source_playlist_id = ?, " +
                        "skip_count = ?, last_skip_at_sec = ?, avg_skip_at_sec = ?, last_duration_sec = ?, " +
                        "first_skipped_at = ?, last_skipped_at = ? " +
                        "WHERE id = ?";
                try (PreparedStatement ps = conn.prepareStatement(updateSql)) {
                    ps.setString(1, mergedSongId);
                    ps.setString(2, songName);
                    ps.setString(3, artist);
                    ps.setString(4, mergedAlbum);
                    ps.setString(5, mergedCover);
                    ps.setInt(6, mergedIsLocal ? 1 : 0);
                    ps.setString(7, mergedFilePath);
                    ps.setString(8, mergedSourcePl);
                    ps.setInt(9, nextCount);
                    ps.setDouble(10, skipAtSec);
                    ps.setDouble(11, nextAvg);
                    ps.setDouble(12, mergedDuration);
                    ps.setLong(13, firstSkipped);
                    ps.setLong(14, lastSkipped);
                    ps.setLong(15, existing.getId());
                    ps.executeUpdate();
                }

                existing.setSongId(mergedSongId);
                existing.setSongName(songName);
                existing.setArtist(artist);
                existing.setAlbum(mergedAlbum);
                existing.setCoverUrl(mergedCover);
                existing.setIsLocal(mergedIsLocal);
                existing.setFilePath(mergedFilePath);
                existing.setSourcePlaylistId(mergedSourcePl);
                existing.setSkipCount(nextCount);
                existing.setLastSkipAtSec(skipAtSec);
                existing.setAvgSkipAtSec(nextAvg);
                existing.setLastDurationSec(mergedDuration);
                existing.setFirstSkippedAt(firstSkipped);
                existing.setLastSkippedAt(lastSkipped);
                return existing;
            }

            String insertSql = "INSERT INTO skip_records (" +
                    "user_email, track_key, song_id, song_name, artist, album, cover_url, " +
                    "is_local, file_path, source_playlist_id, skip_count, " +
                    "last_skip_at_sec, avg_skip_at_sec, last_duration_sec, first_skipped_at, last_skipped_at" +
                    ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)";
            SkipRecordItem item = new SkipRecordItem();
            item.setUserEmail(safeUser);
            item.setTrackKey(trackKey);
            item.setSongId(songId);
            item.setSongName(songName);
            item.setArtist(artist);
            item.setAlbum(album);
            item.setCoverUrl(coverUrl);
            item.setIsLocal(isLocal);
            item.setFilePath(filePath);
            item.setSourcePlaylistId(sourcePlaylistId);
            item.setSkipCount(1);
            item.setLastSkipAtSec(skipAtSec);
            item.setAvgSkipAtSec(skipAtSec);
            item.setLastDurationSec(durationSec);
            item.setFirstSkippedAt(now);
            item.setLastSkippedAt(now);

            try (PreparedStatement ps = conn.prepareStatement(insertSql, Statement.RETURN_GENERATED_KEYS)) {
                ps.setString(1, safeUser);
                ps.setString(2, trackKey);
                ps.setString(3, songId);
                ps.setString(4, songName);
                ps.setString(5, artist);
                ps.setString(6, album);
                ps.setString(7, coverUrl);
                ps.setInt(8, isLocal ? 1 : 0);
                ps.setString(9, filePath);
                ps.setString(10, sourcePlaylistId);
                ps.setDouble(11, skipAtSec);
                ps.setDouble(12, skipAtSec);
                ps.setDouble(13, durationSec);
                ps.setLong(14, now);
                ps.setLong(15, now);
                ps.executeUpdate();
                try (ResultSet rs = ps.getGeneratedKeys()) {
                    if (rs.next()) {
                        item.setId(rs.getLong(1));
                    }
                }
            }
            return item;
        } catch (Exception e) {
            log.error("[SkipRecords] Failed to record skip for key={}", trackKey, e);
            return null;
        }
    }

    @Override
    public List<SkipRecordItem> listRecords(String userEmail, String keyword, int minCount, String sort, int limit) {
        String safeUser = normalizeUserEmail(userEmail);
        int safeMin = Math.max(1, minCount);
        int safeLimit = Math.max(1, Math.min(MAX_LIMIT, limit));
        String kw = keyword != null ? keyword.trim().toLowerCase() : "";

        String orderBy;
        if ("recent".equalsIgnoreCase(sort)) {
            orderBy = "last_skipped_at DESC, skip_count DESC, id DESC";
        } else if ("avg_time".equalsIgnoreCase(sort)) {
            orderBy = "avg_skip_at_sec ASC, skip_count DESC, last_skipped_at DESC";
        } else {
            orderBy = "skip_count DESC, last_skipped_at DESC, id DESC";
        }

        StringBuilder sql = new StringBuilder(
                "SELECT id, user_email, track_key, song_id, song_name, artist, album, cover_url, " +
                        "is_local, file_path, source_playlist_id, skip_count, " +
                        "last_skip_at_sec, avg_skip_at_sec, last_duration_sec, first_skipped_at, last_skipped_at " +
                        "FROM skip_records WHERE user_email = ? AND skip_count >= ?"
        );
        if (!kw.isEmpty()) {
            sql.append(" AND (LOWER(song_name) LIKE ? OR LOWER(artist) LIKE ? OR LOWER(album) LIKE ?)");
        }
        sql.append(" ORDER BY ").append(orderBy).append(" LIMIT ?");

        List<SkipRecordItem> result = new ArrayList<>();
        try (Connection conn = getConnection()) {
            prepareConnection(conn);
            try (PreparedStatement ps = conn.prepareStatement(sql.toString())) {
                int idx = 1;
                ps.setString(idx++, safeUser);
                ps.setInt(idx++, safeMin);
                if (!kw.isEmpty()) {
                    String pattern = "%" + kw + "%";
                    ps.setString(idx++, pattern);
                    ps.setString(idx++, pattern);
                    ps.setString(idx++, pattern);
                }
                ps.setInt(idx, safeLimit);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        result.add(mapRow(rs));
                    }
                }
            }
        } catch (Exception e) {
            log.error("[SkipRecords] Failed to list records", e);
        }
        return result;
    }

    @Override
    public int countRecords(String userEmail, String keyword, int minCount) {
        String safeUser = normalizeUserEmail(userEmail);
        int safeMin = Math.max(1, minCount);
        String kw = keyword != null ? keyword.trim().toLowerCase() : "";
        StringBuilder sql = new StringBuilder(
                "SELECT COUNT(*) FROM skip_records WHERE user_email = ? AND skip_count >= ?"
        );
        if (!kw.isEmpty()) {
            sql.append(" AND (LOWER(song_name) LIKE ? OR LOWER(artist) LIKE ? OR LOWER(album) LIKE ?)");
        }
        try (Connection conn = getConnection()) {
            prepareConnection(conn);
            try (PreparedStatement ps = conn.prepareStatement(sql.toString())) {
                int idx = 1;
                ps.setString(idx++, safeUser);
                ps.setInt(idx++, safeMin);
                if (!kw.isEmpty()) {
                    String pattern = "%" + kw + "%";
                    ps.setString(idx++, pattern);
                    ps.setString(idx++, pattern);
                    ps.setString(idx++, pattern);
                }
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) {
                        return rs.getInt(1);
                    }
                }
            }
        } catch (Exception e) {
            log.error("[SkipRecords] Failed to count records", e);
        }
        return 0;
    }

    @Override
    public int sumSkipCount(String userEmail) {
        String safeUser = normalizeUserEmail(userEmail);
        String sql = "SELECT COALESCE(SUM(skip_count), 0) FROM skip_records WHERE user_email = ?";
        try (Connection conn = getConnection()) {
            prepareConnection(conn);
            try (PreparedStatement ps = conn.prepareStatement(sql)) {
                ps.setString(1, safeUser);
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) {
                        return rs.getInt(1);
                    }
                }
            }
        } catch (Exception e) {
            log.error("[SkipRecords] Failed to sum skip counts", e);
        }
        return 0;
    }

    @Override
    public int deleteByTrackKeys(String userEmail, List<String> trackKeys) {
        if (trackKeys == null || trackKeys.isEmpty()) {
            return 0;
        }
        List<String> cleanKeys = new ArrayList<>();
        for (String k : trackKeys) {
            if (k != null && !k.trim().isEmpty()) {
                cleanKeys.add(sanitize(k, MAX_KEY_LEN));
            }
        }
        if (cleanKeys.isEmpty()) {
            return 0;
        }
        String safeUser = normalizeUserEmail(userEmail);
        String placeholders = String.join(",", Collections.nCopies(cleanKeys.size(), "?"));
        String sql = "DELETE FROM skip_records WHERE user_email = ? AND track_key IN (" + placeholders + ")";
        try (Connection conn = getConnection()) {
            prepareConnection(conn);
            try (PreparedStatement ps = conn.prepareStatement(sql)) {
                ps.setString(1, safeUser);
                for (int i = 0; i < cleanKeys.size(); i++) {
                    ps.setString(i + 2, cleanKeys.get(i));
                }
                return ps.executeUpdate();
            }
        } catch (Exception e) {
            log.error("[SkipRecords] Failed to delete records", e);
            return 0;
        }
    }

    @Override
    public int clearAll(String userEmail) {
        String safeUser = normalizeUserEmail(userEmail);
        String sql = "DELETE FROM skip_records WHERE user_email = ?";
        try (Connection conn = getConnection()) {
            prepareConnection(conn);
            try (PreparedStatement ps = conn.prepareStatement(sql)) {
                ps.setString(1, safeUser);
                return ps.executeUpdate();
            }
        } catch (Exception e) {
            log.error("[SkipRecords] Failed to clear records", e);
            return 0;
        }
    }

    private SkipRecordItem findByUserAndKey(Connection conn, String userEmail, String trackKey) throws SQLException {
        String sql = "SELECT id, user_email, track_key, song_id, song_name, artist, album, cover_url, " +
                "is_local, file_path, source_playlist_id, skip_count, " +
                "last_skip_at_sec, avg_skip_at_sec, last_duration_sec, first_skipped_at, last_skipped_at " +
                "FROM skip_records WHERE user_email = ? AND track_key = ?";
        try (PreparedStatement ps = conn.prepareStatement(sql)) {
            ps.setString(1, userEmail);
            ps.setString(2, trackKey);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    return mapRow(rs);
                }
            }
        }
        return null;
    }

    private SkipRecordItem mapRow(ResultSet rs) throws SQLException {
        SkipRecordItem item = new SkipRecordItem();
        item.setId(rs.getLong("id"));
        item.setUserEmail(rs.getString("user_email"));
        item.setTrackKey(rs.getString("track_key"));
        item.setSongId(rs.getString("song_id"));
        item.setSongName(rs.getString("song_name"));
        item.setArtist(rs.getString("artist"));
        item.setAlbum(rs.getString("album"));
        item.setCoverUrl(rs.getString("cover_url"));
        item.setIsLocal(rs.getInt("is_local") == 1);
        item.setFilePath(rs.getString("file_path"));
        item.setSourcePlaylistId(rs.getString("source_playlist_id"));
        item.setSkipCount(rs.getInt("skip_count"));
        item.setLastSkipAtSec(rs.getDouble("last_skip_at_sec"));
        item.setAvgSkipAtSec(rs.getDouble("avg_skip_at_sec"));
        item.setLastDurationSec(rs.getDouble("last_duration_sec"));
        item.setFirstSkippedAt(rs.getLong("first_skipped_at"));
        item.setLastSkippedAt(rs.getLong("last_skipped_at"));
        return item;
    }

    public static String resolveCanonicalTrackKey(String explicitKey, String songId, String songName, String artist) {
        String trimmedKey = sanitize(explicitKey, MAX_KEY_LEN);
        if (!trimmedKey.isEmpty()) {
            return trimmedKey;
        }
        String cleanId = safeStr(songId);
        if (!cleanId.isEmpty() && !"0".equals(cleanId) && !"null".equalsIgnoreCase(cleanId)) {
            if (NUMERIC_ID_PATTERN.matcher(cleanId).matches()) {
                return sanitize("ne:" + cleanId, MAX_KEY_LEN);
            }
            return sanitize("id:" + cleanId, MAX_KEY_LEN);
        }
        return sanitize("meta:" + safeStr(songName).toLowerCase() + "___" + safeStr(artist).toLowerCase(), MAX_KEY_LEN);
    }

    public static String normalizeUserEmail(String userEmail) {
        if (userEmail == null || userEmail.trim().isEmpty()) {
            return "default_admin";
        }
        return sanitize(userEmail.trim().toLowerCase(), MAX_ID_LEN);
    }

    private static String safeStr(String val) {
        return val == null ? "" : val.trim();
    }

    private static String sanitize(String val, int maxLen) {
        String s = safeStr(val);
        return s.length() <= maxLen ? s : s.substring(0, maxLen);
    }

    private static double safeDouble(Double val) {
        if (val == null || val.isNaN() || val.isInfinite() || val < 0) {
            return 0.0;
        }
        return val;
    }
}
