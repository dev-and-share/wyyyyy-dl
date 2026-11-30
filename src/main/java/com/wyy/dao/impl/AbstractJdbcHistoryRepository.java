package com.wyy.dao.impl;

import com.google.common.collect.Lists;
import com.wyy.dao.IHistoryStorageRepository;
import com.wyy.models.dtos.DownloadHistoryItem;
import com.wyy.models.dtos.FolderCheckDTO;
import com.wyy.models.dtos.FolderItemDTO;
import com.wyy.models.dtos.TrackDTO;
import com.wyy.service.storage.IStorageService;
import com.wyy.utils.TagUtils;
import jakarta.annotation.PostConstruct;
import lombok.extern.slf4j.Slf4j;
import org.apache.commons.lang3.StringUtils;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.sql.*;
import java.util.*;
import java.util.stream.Collectors;

/**
 * 关系型数据库 (JDBC) 持久化抽象基类 (Template Method Pattern)
 * 封装 SQLite 与 PostgreSQL 通用的 SQL 查询、本地曲库目录扫描与文件探测逻辑。
 * 差异化的数据库连接获取与 SQL 方言（自增主键类型、主键冲突策略）由具体子类实现。
 */
@Slf4j
public abstract class AbstractJdbcHistoryRepository implements IHistoryStorageRepository {

    @Value("${download.path}")
    protected String downloadPath;

    @Value("${host.download.path:}")
    protected String hostDownloadPath;

    @Value("${external.library.paths:}")
    protected String externalLibraryPaths;

    @Value("${external.library.host.path:}")
    protected String externalLibraryHostPath;

    @Value("${external.library.container.path:/media/external}")
    protected String externalLibraryContainerPath;

    @Autowired(required = false)
    protected IStorageService storageService;

    protected final Set<String> ignoredFolderSet = Collections.synchronizedSet(new HashSet<>());

    // ==========================================
    // 抽象模板方法 (由 SQLite / PostgreSQL 差异化提供)
    // ==========================================
    protected abstract Connection getConnection() throws SQLException;
    protected abstract String getAutoIncrementPkSql();
    protected abstract String getBatchLikedSongsInsertSql();

    @PostConstruct
    public void init() {
        try {
            initSchema();
            loadIgnoredFolders();
            log.info("✅ [{}] 关系型持久化存储初始化完毕", getClass().getSimpleName());
        } catch (Exception e) {
            log.error("❌ [{}] 初始化数据库异常", getClass().getSimpleName(), e);
        }
    }

    protected void initSchema() throws Exception {
        try (Connection conn = getConnection();
             Statement stmt = conn.createStatement()) {

            String autoIncCol = getAutoIncrementPkSql();

            String sql = "CREATE TABLE IF NOT EXISTS download_history (" +
                    autoIncCol + ", " +
                    "song_id BIGINT, " +
                    "song_name TEXT, " +
                    "artist TEXT, " +
                    "album TEXT, " +
                    "file_path TEXT, " +
                    "file_size BIGINT, " +
                    "quality VARCHAR(64), " +
                    "status VARCHAR(64), " +
                    "source VARCHAR(64) DEFAULT 'netease', " +
                    "lyric_source VARCHAR(64), " +
                    "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP" +
                    ")";
            stmt.execute(sql);

            String rawSql = "CREATE TABLE IF NOT EXISTS download_history_raw (" +
                    "history_id BIGINT PRIMARY KEY, " +
                    "raw_json TEXT, " +
                    "updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, " +
                    "FOREIGN KEY(history_id) REFERENCES download_history(id) ON DELETE CASCADE" +
                    ")";
            stmt.execute(rawSql);

            String ignoredSql = "CREATE TABLE IF NOT EXISTS ignored_folders (" +
                    autoIncCol + ", " +
                    "folder_path VARCHAR(512) UNIQUE, " +
                    "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP" +
                    ")";
            stmt.execute(ignoredSql);

            String likedSql = "CREATE TABLE IF NOT EXISTS liked_songs (" +
                    "song_id BIGINT PRIMARY KEY, " +
                    "song_name TEXT, " +
                    "artist TEXT, " +
                    "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP" +
                    ")";
            stmt.execute(likedSql);

            String legacyIdsSql = "CREATE TABLE IF NOT EXISTS legacy_downloaded_ids (" +
                    "song_id BIGINT PRIMARY KEY, " +
                    "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP" +
                    ")";
            stmt.execute(legacyIdsSql);

            String configSql = "CREATE TABLE IF NOT EXISTS system_config (" +
                    "config_key VARCHAR(128) PRIMARY KEY, " +
                    "config_value TEXT, " +
                    "updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP" +
                    ")";
            stmt.execute(configSql);

            String localPlaylistsSql = "CREATE TABLE IF NOT EXISTS local_playlists (" +
                    "id VARCHAR(64) PRIMARY KEY, " +
                    "name TEXT NOT NULL, " +
                    "cover_url TEXT, " +
                    "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP" +
                    ")";
            stmt.execute(localPlaylistsSql);

            // 🌟 初始化系统内置专属歌单：本地我喜欢的音乐 (保留歌单，置顶展示，不允许删除)
            String initFavSql = "INSERT OR IGNORE INTO local_playlists (id, name, cover_url) " +
                    "VALUES ('local_favorites', '本地我喜欢的音乐', '/favicon.png')";
            stmt.execute(initFavSql);

            String localPlaylistTracksSql = "CREATE TABLE IF NOT EXISTS local_playlist_tracks (" +
                    autoIncCol + ", " +
                    "playlist_id VARCHAR(64), " +
                    "history_id BIGINT, " +
                    "song_name TEXT, " +
                    "artist TEXT, " +
                    "file_path TEXT, " +
                    "cover_url TEXT, " +
                    "order_num INT DEFAULT 0, " +
                    "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP" +
                    ")";
            stmt.execute(localPlaylistTracksSql);

            createIndexesSafely(stmt);
            cleanDuplicatePlaylistTracksSafely(stmt);
            migrateLocalPlaylistsTableSafely(stmt);
            migrateDownloadHistoryTableSafely(stmt);
        }
    }

    protected void migrateDownloadHistoryTableSafely(Statement stmt) {
        try {
            stmt.execute("ALTER TABLE download_history ADD COLUMN source VARCHAR(64) DEFAULT 'netease'");
            log.info("成功为 download_history 增加 source 字段");
        } catch (Exception ignored) {
        }
        try {
            stmt.execute("ALTER TABLE download_history ADD COLUMN lyric_source VARCHAR(64)");
            log.info("成功为 download_history 增加 lyric_source 字段");
        } catch (Exception ignored) {
        }
    }

    protected void migrateLocalPlaylistsTableSafely(Statement stmt) {
        try {
            stmt.execute("ALTER TABLE local_playlists ADD COLUMN user_email VARCHAR(128)");
            log.info("成功为 local_playlists 增加 user_email 字段");
        } catch (Exception ignored) {
        }
        try {
            stmt.execute("CREATE INDEX IF NOT EXISTS idx_lp_user_email ON local_playlists(user_email)");
        } catch (Exception ignored) {
        }
        try {
            // 清理并更新旧版本地红心歌单名称中冗余的 ❤️ 前缀
            stmt.executeUpdate("UPDATE local_playlists SET name = '本地我喜欢的音乐' WHERE id LIKE 'local_favorites%' AND (name = '❤️ 本地我喜欢的音乐' OR name LIKE '❤️ %')");
        } catch (Exception ignored) {
        }
    }

    protected void cleanDuplicatePlaylistTracksSafely(Statement stmt) {
        try {
            // 清理历史累积的重复歌曲（按歌单 + 歌名 + 歌手去重，保留最早一条）
            String dedupeSql = "DELETE FROM local_playlist_tracks WHERE id NOT IN (" +
                    "SELECT MIN(id) FROM local_playlist_tracks " +
                    "GROUP BY playlist_id, song_name, COALESCE(artist, '')" +
                    ")";
            stmt.execute(dedupeSql);
        } catch (Exception ignored) {
        }
    }

    protected void createIndexesSafely(Statement stmt) {
        String[] indexes = {
                "CREATE INDEX IF NOT EXISTS idx_dh_song_id ON download_history(song_id)",
                "CREATE INDEX IF NOT EXISTS idx_dh_name_artist ON download_history(song_name, artist)",
                "CREATE INDEX IF NOT EXISTS idx_dh_created_at ON download_history(created_at)",
                "CREATE INDEX IF NOT EXISTS idx_lpt_playlist_id ON local_playlist_tracks(playlist_id)"
        };
        for (String idxSql : indexes) {
            try {
                stmt.execute(idxSql);
            } catch (Exception ignored) {
            }
        }
    }

    protected void loadIgnoredFolders() {
        try (Connection conn = getConnection();
             Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery("SELECT folder_path FROM ignored_folders")) {
            while (rs.next()) {
                String p = rs.getString("folder_path");
                if (p != null && !p.trim().isEmpty()) {
                    ignoredFolderSet.add(p.trim());
                }
            }
        } catch (Exception e) {
            log.warn("载入已忽略目录失败: {}", e.getMessage());
        }
    }

    // ==========================================
    // 1. 系统配置
    // ==========================================
    @Override
    public void saveConfig(String key, String value) {
        if (key == null || key.trim().isEmpty()) return;
        try (Connection conn = getConnection()) {
            boolean exists = false;
            try (PreparedStatement check = conn.prepareStatement("SELECT 1 FROM system_config WHERE config_key = ?")) {
                check.setString(1, key);
                try (ResultSet rs = check.executeQuery()) {
                    exists = rs.next();
                }
            }
            if (exists) {
                try (PreparedStatement update = conn.prepareStatement("UPDATE system_config SET config_value = ?, updated_at = CURRENT_TIMESTAMP WHERE config_key = ?")) {
                    update.setString(1, value);
                    update.setString(2, key);
                    update.executeUpdate();
                }
            } else {
                try (PreparedStatement insert = conn.prepareStatement("INSERT INTO system_config (config_key, config_value) VALUES (?, ?)")) {
                    insert.setString(1, key);
                    insert.setString(2, value);
                    insert.executeUpdate();
                }
            }
        } catch (Exception e) {
            log.error("保存系统配置失败: key={}", key, e);
        }
    }

    @Override
    public String getConfig(String key) {
        if (key == null || key.trim().isEmpty()) return null;
        try (Connection conn = getConnection();
             PreparedStatement stmt = conn.prepareStatement("SELECT config_value FROM system_config WHERE config_key = ?")) {
            stmt.setString(1, key);
            try (ResultSet rs = stmt.executeQuery()) {
                if (rs.next()) {
                    return rs.getString("config_value");
                }
            }
        } catch (Exception e) {
            log.warn("读取系统配置失败: key={}, 异常: {}", key, e.getMessage());
        }
        return null;
    }

    // ==========================================
    // 2. 红心单曲 (Likes)
    // ==========================================
    @Override
    public boolean addLikedSong(Long songId, String songName, String artist) {
        if (songId == null || songId <= 0) return false;
        String sql = "INSERT INTO liked_songs (song_id, song_name, artist, created_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            pstmt.setLong(1, songId);
            pstmt.setString(2, songName);
            pstmt.setString(3, artist);
            return pstmt.executeUpdate() > 0;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public boolean removeLikedSong(Long songId) {
        if (songId == null || songId <= 0) return false;
        String sql = "DELETE FROM liked_songs WHERE song_id = ?";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            pstmt.setLong(1, songId);
            return pstmt.executeUpdate() > 0;
        } catch (Exception e) {
            log.error("从本地数据库移除红心单曲失败, songId={}", songId, e);
            return false;
        }
    }

    @Override
    public boolean isLiked(Long songId) {
        if (songId == null || songId <= 0) return false;
        String sql = "SELECT 1 FROM liked_songs WHERE song_id = ?";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            pstmt.setLong(1, songId);
            try (ResultSet rs = pstmt.executeQuery()) {
                return rs.next();
            }
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public Set<Long> getLikedSongIds() {
        Set<Long> ids = new HashSet<>();
        String sql = "SELECT song_id FROM liked_songs";
        try (Connection conn = getConnection();
             Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery(sql)) {
            while (rs.next()) {
                ids.add(rs.getLong("song_id"));
            }
        } catch (Exception e) {
            log.error("查询本地数据库红心单曲列表失败", e);
        }
        return ids;
    }

    @Override
    public void syncLikedSongIds(List<Long> onlineIds) {
        if (onlineIds == null || onlineIds.isEmpty()) return;
        String sql = getBatchLikedSongsInsertSql();
        try (Connection conn = getConnection()) {
            conn.setAutoCommit(false);
            try (PreparedStatement pstmt = conn.prepareStatement(sql)) {
                for (Long id : onlineIds) {
                    if (id != null && id > 0) {
                        pstmt.setLong(1, id);
                        pstmt.addBatch();
                    }
                }
                pstmt.executeBatch();
            }
            conn.commit();
        } catch (Exception e) {
            log.warn("同步线上红心至数据库失败: {}", e.getMessage());
        }
    }

    // ==========================================
    // 3. 下载历史 CRUD
    // ==========================================
    @Override
    public synchronized long addRecord(Long songId, String songName, String artist, String album, String filePath, Long fileSize, String quality, String status) {
        return addRecord(songId, songName, artist, album, filePath, fileSize, quality, status, "netease");
    }

    @Override
    public synchronized long addRecord(Long songId, String songName, String artist, String album, String filePath, Long fileSize, String quality, String status, String source) {
        String insertSql = "INSERT INTO download_history (song_id, song_name, artist, album, file_path, file_size, quality, status, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(insertSql, Statement.RETURN_GENERATED_KEYS)) {
            if (songId != null) {
                pstmt.setLong(1, songId);
            } else {
                pstmt.setNull(1, Types.BIGINT);
            }
            pstmt.setString(2, songName);
            pstmt.setString(3, artist);
            pstmt.setString(4, album);
            pstmt.setString(5, toRelativePath(filePath));
            pstmt.setLong(6, fileSize != null ? fileSize : 0L);
            pstmt.setString(7, quality);
            pstmt.setString(8, status);
            pstmt.setString(9, StringUtils.defaultIfBlank(source, "netease"));

            int affected = pstmt.executeUpdate();
            if (affected > 0) {
                try (ResultSet rs = pstmt.getGeneratedKeys()) {
                    if (rs.next()) {
                        return rs.getLong(1);
                    }
                }
            }
        } catch (Exception e) {
            log.error("保存下载历史记录异常: songName={}, artist={}, source={}", songName, artist, source, e);
        }
        return -1;
    }

    @Override
    public boolean updateLyricSource(Long historyId, String lyricSource) {
        if (historyId == null || historyId <= 0) return false;
        String sql = "UPDATE download_history SET lyric_source = ? WHERE id = ?";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            if (StringUtils.isBlank(lyricSource)) {
                pstmt.setNull(1, Types.VARCHAR);
            } else {
                pstmt.setString(1, lyricSource.trim());
            }
            pstmt.setLong(2, historyId);
            return pstmt.executeUpdate() > 0;
        } catch (Exception e) {
            log.error("更新歌词来源标识失败: historyId={}, lyricSource={}", historyId, lyricSource, e);
            return false;
        }
    }

    @Override
    public void saveRawJson(Long historyId, String rawJson) {
        if (historyId == null || historyId <= 0 || rawJson == null) return;
        String sql = "INSERT INTO download_history_raw (history_id, raw_json, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            pstmt.setLong(1, historyId);
            pstmt.setString(2, rawJson);
            pstmt.executeUpdate();
        } catch (Exception e) {
            log.error("保存 Raw JSON 异常, historyId={}", historyId, e);
        }
    }

    @Override
    public String getRawJson(Long historyId) {
        if (historyId == null || historyId <= 0) return null;
        String sql = "SELECT raw_json FROM download_history_raw WHERE history_id = ?";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            pstmt.setLong(1, historyId);
            try (ResultSet rs = pstmt.executeQuery()) {
                if (rs.next()) {
                    return rs.getString("raw_json");
                }
            }
        } catch (Exception e) {
            log.error("读取 Raw JSON 异常, historyId={}", historyId, e);
        }
        return null;
    }

    @Override
    public DownloadHistoryItem getRecordById(Long historyId) {
        if (historyId == null || historyId <= 0) return null;
        String sql = "SELECT * FROM download_history WHERE id = ?";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            pstmt.setLong(1, historyId);
            try (ResultSet rs = pstmt.executeQuery()) {
                if (rs.next()) {
                    return mapItemFromRs(rs);
                }
            }
        } catch (Exception e) {
            log.error("根据 id 查询历史记录异常, historyId={}", historyId, e);
        }
        return null;
    }

    @Override
    public List<DownloadHistoryItem> getRecordsByIds(List<Long> ids) {
        if (ids == null || ids.isEmpty()) return Collections.emptyList();
        String inSql = ids.stream().map(i -> "?").collect(Collectors.joining(","));
        String sql = "SELECT * FROM download_history WHERE id IN (" + inSql + ") ORDER BY id DESC";
        List<DownloadHistoryItem> list = new ArrayList<>();
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            for (int i = 0; i < ids.size(); i++) {
                pstmt.setLong(i + 1, ids.get(i));
            }
            try (ResultSet rs = pstmt.executeQuery()) {
                while (rs.next()) {
                    list.add(mapItemFromRs(rs));
                }
            }
        } catch (Exception e) {
            log.error("根据 ID 列表批量查询记录异常, size={}", ids.size(), e);
        }
        return list;
    }

    @Override
    public List<DownloadHistoryItem> getRecords(String keyword, int page, int pageSize) {
        StringBuilder sql = new StringBuilder("SELECT * FROM download_history WHERE 1=1 ");
        List<Object> params = new ArrayList<>();
        if (keyword != null && !keyword.trim().isEmpty()) {
            sql.append("AND (song_name LIKE ? OR artist LIKE ? OR album LIKE ?) ");
            String kw = "%" + keyword.trim() + "%";
            params.add(kw);
            params.add(kw);
            params.add(kw);
        }
        sql.append("ORDER BY id DESC LIMIT ? OFFSET ?");
        params.add(pageSize);
        params.add((page - 1) * pageSize);

        List<DownloadHistoryItem> list = new ArrayList<>();
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql.toString())) {
            for (int i = 0; i < params.size(); i++) {
                pstmt.setObject(i + 1, params.get(i));
            }
            try (ResultSet rs = pstmt.executeQuery()) {
                while (rs.next()) {
                    list.add(mapItemFromRs(rs));
                }
            }
        } catch (Exception e) {
            log.error("分页查询下载历史记录异常: keyword={}, page={}", keyword, page, e);
        }
        return list;
    }

    @Override
    public int countRecords(String keyword) {
        StringBuilder sql = new StringBuilder("SELECT COUNT(*) FROM download_history WHERE 1=1 ");
        List<Object> params = new ArrayList<>();
        if (keyword != null && !keyword.trim().isEmpty()) {
            sql.append("AND (song_name LIKE ? OR artist LIKE ? OR album LIKE ?) ");
            String kw = "%" + keyword.trim() + "%";
            params.add(kw);
            params.add(kw);
            params.add(kw);
        }
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql.toString())) {
            for (int i = 0; i < params.size(); i++) {
                pstmt.setObject(i + 1, params.get(i));
            }
            try (ResultSet rs = pstmt.executeQuery()) {
                if (rs.next()) {
                    return rs.getInt(1);
                }
            }
        } catch (Exception e) {
            log.error("统计历史记录数异常: keyword={}", keyword, e);
        }
        return 0;
    }

    @Override
    public boolean deleteRecord(Long id) {
        if (id == null || id <= 0) return false;
        String sql = "DELETE FROM download_history WHERE id = ?";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            pstmt.setLong(1, id);
            return pstmt.executeUpdate() > 0;
        } catch (Exception e) {
            log.error("删除记录失败: id={}", id, e);
            return false;
        }
    }

    @Override
    public boolean deleteSongFileAndRecord(Long songId, String name, String artist) {
        DownloadHistoryItem item = findLocalFileBySongOrName(songId, name, artist);
        if (item == null) return false;
        try {
            if (storageService != null && storageService.isCloudStorage() && item.getRelativePath() != null && !item.getRelativePath().isEmpty()) {
                storageService.deleteFile(item.getRelativePath());
            }
            if (item.getFilePath() != null) {
                File targetFile = resolveFile(item.getFilePath());
                if (targetFile.exists() && targetFile.isFile()) {
                    targetFile.delete();
                }
            }
            return deleteRecord(item.getId());
        } catch (Exception e) {
            log.error("物理删除曲目及记录失败: songId={}, name={}", songId, name, e);
            return false;
        }
    }

    // ==========================================
    // 4. 音轨匹配与查重
    // ==========================================
    private static final java.util.regex.Pattern LIVE_VERSION_PATTERN =
            java.util.regex.Pattern.compile("(?i)(?:(?<![a-z])live(?![a-z])|演唱会|现场版|现场)");

    /**
     * Checks whether a track or its metadata/path represents a Live / concert recording.
     */
    public static boolean isLiveVersion(String songName, String album, String filePath) {
        return (songName != null && LIVE_VERSION_PATTERN.matcher(songName).find())
                || (album != null && LIVE_VERSION_PATTERN.matcher(album).find())
                || (filePath != null && LIVE_VERSION_PATTERN.matcher(filePath).find());
    }

    public static boolean isLiveVersion(DownloadHistoryItem item) {
        if (item == null) return false;
        return isLiveVersion(item.getSongName(), item.getAlbum(), item.getFilePath());
    }

    /**
     * 🎧 综合音质评级打分体系（多版本本地文件竞争择优）：
     * - 非 Live 录音室版本默认优先于 Live 现场版（除非明确检索 Live 版）
     * - Hi-Res 无损母带 (24bit/96kHz 等) > CD 级真无损 (FLAC/APE/WAV) > 320k 极高 > 192~256k 高 > 128k 标准
     * - 附加真实物理文件格式与大小加权，严防假无损，确保自动定位到最佳版本
     */
    public int calculateTrackQualityScore(DownloadHistoryItem item) {
        return calculateTrackQualityScore(item, false);
    }

    public int calculateTrackQualityScore(DownloadHistoryItem item, boolean preferLive) {
        if (item == null) return -1;
        int score = 0;
        String q = item.getQuality() != null ? item.getQuality().toLowerCase() : "";
        String path = item.getFilePath() != null ? item.getFilePath().toLowerCase() : "";

        // 0. 版本倾向加权：默认优先非 Live 录音室版；仅当显式请求 Live 时才优先 Live
        boolean isLive = isLiveVersion(item);
        if (preferLive ? isLive : !isLive) {
            score += 1000000;
        }

        // 1. 音质档位基础分
        if (q.contains("hires") || q.contains("hr")) {
            score += 500000;
        } else if (q.contains("lossless") || q.contains("flac") || q.contains("sq")) {
            score += 400000;
        } else if (q.contains("exhigh") || q.contains("320") || q.contains("hq")) {
            score += 300000;
        } else if (q.contains("higher") || q.contains("192") || q.contains("256")) {
            score += 200000;
        } else if (q.contains("standard") || q.contains("128")) {
            score += 100000;
        }

        // 2. 真实无损文件扩展名加权（防止被标记为 lossless 的 MP3 伪冒）
        if (path.endsWith(".flac") || path.endsWith(".wav") || path.endsWith(".ape") || path.endsWith(".alac") || path.endsWith(".dsf")) {
            score += 250000;
        } else if (path.endsWith(".m4a") || path.endsWith(".aac")) {
            score += 50000; // AAC 在相同码率下音质通常优于 MP3
        }

        // 3. 文件物理大小加权（每 100KB 加 1 分，上限 50000 分，优先选用体积更完整、码率更高的大文件）
        if (item.getFileSize() != null && item.getFileSize() > 0) {
            score += Math.min(50000, (int) (item.getFileSize() / (100 * 1024)));
        }

        return score;
    }

    @Override
    public DownloadHistoryItem findLocalFileBySongId(Long songId) {
        if (songId == null || songId <= 0) return null;
        String sql = "SELECT * FROM download_history WHERE song_id = ? ORDER BY id DESC";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            pstmt.setLong(1, songId);
            List<DownloadHistoryItem> candidates = new ArrayList<>();
            try (ResultSet rs = pstmt.executeQuery()) {
                while (rs.next()) {
                    DownloadHistoryItem item = mapItemFromRs(rs);
                    if (Boolean.TRUE.equals(item.getFileExists())) {
                        candidates.add(item);
                    }
                }
            }
            if (!candidates.isEmpty()) {
                candidates.sort(Comparator.comparingInt((DownloadHistoryItem c) -> calculateTrackQualityScore(c)).reversed());
                DownloadHistoryItem best = candidates.get(0);
                if (candidates.size() > 1) {
                    log.info("🎯 多版本音质择优: songId={} 找到 {} 个本地版本，最优版本质量={}, 大小={}MB, 路径={}",
                            songId, candidates.size(), best.getQuality(),
                            best.getFileSize() != null ? best.getFileSize() / (1024 * 1024) : 0, best.getFilePath());
                }
                return best;
            }
        } catch (Exception e) {
            log.error("根据 song_id 查询记录异常: songId={}", songId, e);
        }
        return null;
    }

    @Override
    public DownloadHistoryItem findLocalFileBySongOrName(Long songId, String name, String artist) {
        List<DownloadHistoryItem> matchedCandidates = new ArrayList<>();

        // 1. 优先根据 song_id 精确查找候选
        if (songId != null && songId > 0) {
            String sql = "SELECT * FROM download_history WHERE song_id = ? ORDER BY id DESC";
            try (Connection conn = getConnection();
                 PreparedStatement pstmt = conn.prepareStatement(sql)) {
                pstmt.setLong(1, songId);
                try (ResultSet rs = pstmt.executeQuery()) {
                    while (rs.next()) {
                        DownloadHistoryItem item = mapItemFromRs(rs);
                        if (Boolean.TRUE.equals(item.getFileExists())) {
                            matchedCandidates.add(item);
                        }
                    }
                }
            } catch (Exception e) {
                log.error("按 songId 查询本地文件失败, songId={}", songId, e);
            }
        }

        // 2. 智能跨专辑/跨文件名比对：核心歌名完全匹配 + 歌手严格匹配
        if (name != null && !name.trim().isEmpty()) {
            String targetCleanName = name.trim();
            String targetNormName = normalizeTrackName(targetCleanName);
            String targetArtist = (artist != null) ? artist.trim() : "";

            if (!targetNormName.isEmpty()) {
                String sql = "SELECT * FROM download_history WHERE song_name = ? OR song_name LIKE ? ORDER BY id DESC LIMIT 50";
                try (Connection conn = getConnection();
                     PreparedStatement pstmt = conn.prepareStatement(sql)) {
                    pstmt.setString(1, targetCleanName);
                    pstmt.setString(2, targetNormName + "%");
                    try (ResultSet rs = pstmt.executeQuery()) {
                        while (rs.next()) {
                            DownloadHistoryItem item = mapItemFromRs(rs);
                            if (Boolean.TRUE.equals(item.getFileExists())) {
                                String localName = item.getSongName() != null ? item.getSongName().trim() : "";
                                String localNormName = normalizeTrackName(localName);

                                if (targetNormName.equals(localNormName)) {
                                    String localArtist = item.getArtist() != null ? item.getArtist().trim() : "";

                                    // Case A: 双方都有歌手信息，支持别名与文件所在目录/文件名前缀匹配
                                    if (com.wyy.utils.ArtistMatchUtils.isArtistOrPathMatch(
                                            targetArtist, localArtist, item.getFilePath(), item.getRelativePath())) {
                                        matchedCandidates.add(item);
                                    }
                                    // Case B: 未剥离括号的完整歌名严格全字相等，且一方缺少歌手，且歌名长度 >= 4 字符
                                    else if ((targetArtist.isEmpty() || localArtist.isEmpty()) 
                                            && targetCleanName.equalsIgnoreCase(localName) 
                                            && targetNormName.length() >= 4) {
                                        matchedCandidates.add(item);
                                    }
                                }
                            }
                        }
                    }
                } catch (Exception e) {
                    log.error("按歌名歌手匹配本地文件失败: name={}, artist={}", name, artist, e);
                }
            }
        }

        if (!matchedCandidates.isEmpty()) {
            // 去重并按最高音质打分降序择优
            Map<String, DownloadHistoryItem> uniqueByPath = new LinkedHashMap<>();
            for (DownloadHistoryItem cand : matchedCandidates) {
                if (cand.getFilePath() != null) {
                    uniqueByPath.putIfAbsent(cand.getFilePath(), cand);
                }
            }
            List<DownloadHistoryItem> sorted = new ArrayList<>(uniqueByPath.values());
            boolean preferLive = isLiveVersion(name, null, null);
            sorted.sort(Comparator.comparingInt((DownloadHistoryItem c) -> calculateTrackQualityScore(c, preferLive)).reversed());
            DownloadHistoryItem best = sorted.get(0);

            try (Connection conn = getConnection()) {
                autoBindSongIdIfMissing(conn, songId, best);
            } catch (Exception ignored) {}

            if (sorted.size() > 1) {
                log.info("🎯 多版本音质择优成功: 《{}》({}) 共命中 {} 个本地版本，已自动选用最高音质版本 [{}], 大小={}MB, 路径={}",
                        name, artist, sorted.size(), best.getQuality(),
                        best.getFileSize() != null ? best.getFileSize() / (1024 * 1024) : 0, best.getFilePath());
            } else {
                log.info("🎯 本地精准命中唯一音轨: 《{}》({}) -> 路径: {}", name, artist, best.getFilePath());
            }
            return best;
        }

        log.warn("⚠️ 未找到本地可用的匹配文件: songId={}, name={}, artist={}", songId, name, artist);
        return null;
    }

    private void autoBindSongIdIfMissing(Connection conn, Long songId, DownloadHistoryItem item) {
        if (conn == null || songId == null || songId <= 0 || item == null || item.getId() == null) {
            return;
        }
        if (item.getSongId() != null && item.getSongId() > 0) {
            return;
        }
        try (PreparedStatement updateStmt = conn.prepareStatement(
                "UPDATE download_history SET song_id = ? WHERE id = ? AND (song_id IS NULL OR song_id = 0)")) {
            updateStmt.setLong(1, songId);
            updateStmt.setLong(2, item.getId());
            int affected = updateStmt.executeUpdate();
            if (affected > 0) {
                item.setSongId(songId);
                log.info("🔗 [自愈] 自动补全历史记录关联 songId: recordId={}, songId={}", item.getId(), songId);
            }
        } catch (Exception updateEx) {
            log.warn("自动补全历史记录关联 songId 异常: recordId={}, songId={}", item.getId(), songId, updateEx);
        }
    }

    @Override
    public List<DownloadHistoryItem> getRecordsBySongIds(List<Long> songIds) {
        if (songIds == null || songIds.isEmpty()) return Collections.emptyList();
        String inSql = songIds.stream().map(i -> "?").collect(Collectors.joining(","));
        String sql = "SELECT * FROM download_history WHERE song_id IN (" + inSql + ") ORDER BY id DESC";
        List<DownloadHistoryItem> list = new ArrayList<>();
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            for (int i = 0; i < songIds.size(); i++) {
                pstmt.setLong(i + 1, songIds.get(i));
            }
            try (ResultSet rs = pstmt.executeQuery()) {
                while (rs.next()) {
                    list.add(mapItemFromRs(rs));
                }
            }
        } catch (Exception e) {
            log.error("批量查询曲目异常: size={}", songIds.size(), e);
        }
        return list;
    }

    @Override
    public void markLocalStatusBatch(List<TrackDTO> tracks) {
        if (tracks == null || tracks.isEmpty()) return;
        List<Long> songIds = tracks.stream()
                .map(TrackDTO::getId)
                .filter(id -> id != null && id > 0)
                .collect(Collectors.toList());

        Map<Long, DownloadHistoryItem> hitMap = new HashMap<>();
        if (!songIds.isEmpty()) {
            for (List<Long> chunk : Lists.partition(songIds, 500)) {
                List<DownloadHistoryItem> found = getRecordsBySongIds(chunk);
                for (DownloadHistoryItem item : found) {
                    if (Boolean.TRUE.equals(item.getFileExists()) && item.getFileSize() != null && item.getFileSize() > 0) {
                        hitMap.put(item.getSongId(), item);
                    }
                }
            }
        }

        List<TrackDTO> unmatched = new ArrayList<>();
        for (TrackDTO track : tracks) {
            if (track == null) continue;
            DownloadHistoryItem item = hitMap.get(track.getId());
            if (item != null) {
                track.setIsLocal(true);
                // 🚀 若云端曲目缺少歌手，使用本地曲库的真实歌手补齐！
                if ((track.getArtists() == null || track.getArtists().trim().isEmpty() || "未知歌手".equals(track.getArtists().trim()))
                        && item.getArtist() != null && !item.getArtist().trim().isEmpty() && !"未知歌手".equals(item.getArtist().trim())) {
                    track.setArtists(item.getArtist().trim());
                }
                if ((track.getAlbum() == null || track.getAlbum().trim().isEmpty()) && item.getAlbum() != null && !item.getAlbum().trim().isEmpty()) {
                    track.setAlbum(item.getAlbum().trim());
                }
            } else if (track.getName() != null && !track.getName().trim().isEmpty()) {
                unmatched.add(track);
            }
        }

        // 🚀 智能跨版本/跨 ID 兜底匹配：按 (歌名 + 歌手/文件夹路径) 比对已存在且有效的本地音轨
        if (!unmatched.isEmpty()) {
            Set<String> cleanNames = new LinkedHashSet<>();
            for (TrackDTO t : unmatched) {
                String rawName = t.getName().trim();
                if (!rawName.isEmpty()) {
                    cleanNames.add(rawName);
                    String stripped = stripTrackBrackets(rawName);
                    if (!stripped.isEmpty()) {
                        cleanNames.add(stripped);
                    }
                }
            }

            if (!cleanNames.isEmpty()) {
                List<String> nameList = new ArrayList<>(cleanNames);
                for (List<String> nameChunk : Lists.partition(nameList, 200)) {
                    String inSql = nameChunk.stream().map(n -> "?").collect(Collectors.joining(","));
                    String sql = "SELECT * FROM download_history WHERE song_name IN (" + inSql + ") AND status = 'SUCCESS' AND file_size > 0 ORDER BY id DESC";
                    try (Connection conn = getConnection();
                         PreparedStatement pstmt = conn.prepareStatement(sql)) {
                        for (int i = 0; i < nameChunk.size(); i++) {
                            pstmt.setString(i + 1, nameChunk.get(i));
                        }
                        List<DownloadHistoryItem> candidateItems = new ArrayList<>();
                        try (ResultSet rs = pstmt.executeQuery()) {
                            while (rs.next()) {
                                DownloadHistoryItem candidate = mapItemFromRs(rs);
                                if (Boolean.TRUE.equals(candidate.getFileExists())) {
                                    candidateItems.add(candidate);
                                }
                            }
                        }
                        for (TrackDTO t : unmatched) {
                            if (Boolean.TRUE.equals(t.getIsLocal())) continue;
                            String tName = t.getName().trim();
                            String tNormName = normalizeTrackName(tName);
                            String tArtist = t.getArtists() != null ? t.getArtists().trim() : "";

                            for (DownloadHistoryItem cand : candidateItems) {
                                String candName = cand.getSongName() != null ? cand.getSongName().trim() : "";
                                String candNormName = normalizeTrackName(candName);
                                if (tNormName.equals(candNormName)) {
                                    String candArtist = cand.getArtist() != null ? cand.getArtist().trim() : "";
                                    if (com.wyy.utils.ArtistMatchUtils.isArtistOrPathMatch(
                                            tArtist, candArtist, cand.getFilePath(), cand.getRelativePath())
                                            || ((tArtist.isEmpty() || candArtist.isEmpty()) && tName.equalsIgnoreCase(candName) && tNormName.length() >= 4)) {
                                        t.setIsLocal(true);
                                        // 补齐真实歌手与专辑
                                        if ((t.getArtists() == null || t.getArtists().trim().isEmpty() || "未知歌手".equals(t.getArtists().trim()))
                                                && cand.getArtist() != null && !cand.getArtist().trim().isEmpty() && !"未知歌手".equals(cand.getArtist().trim())) {
                                            t.setArtists(cand.getArtist().trim());
                                        }
                                        if ((t.getAlbum() == null || t.getAlbum().trim().isEmpty()) && cand.getAlbum() != null && !cand.getAlbum().trim().isEmpty()) {
                                            t.setAlbum(cand.getAlbum().trim());
                                        }
                                        break;
                                    }
                                }
                            }
                        }
                    } catch (Exception e) {
                        log.debug("批量按歌名匹配本地音轨异常", e);
                    }
                }
            }
        }
    }

    // ==========================================
    // 5. 统计与维护
    // ==========================================
    @Override
    public Map<String, Object> getStats() {
        Map<String, Object> stats = new HashMap<>();
        String sql = "SELECT COUNT(*) as total_count, COALESCE(SUM(file_size), 0) as total_size FROM download_history";
        try (Connection conn = getConnection();
             Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery(sql)) {
            if (rs.next()) {
                long totalCount = rs.getLong("total_count");
                long totalSize = rs.getLong("total_size");
                stats.put("total", totalCount);
                stats.put("totalCount", totalCount);
                stats.put("totalTracks", totalCount);
                stats.put("successTotal", totalCount);
                stats.put("totalSize", totalSize);
                stats.put("totalSizeFormatted", formatSize(totalSize));
                stats.put("missingCount", getMissingRecords().size());
                stats.put("nonMp3Count", getNonMp3Records().size());
            }
        } catch (Exception e) {
            log.error("查询持久化统计异常", e);
        }
        return stats;
    }

    @Override
    public List<DownloadHistoryItem> getMissingRecords() {
        List<DownloadHistoryItem> missing = new ArrayList<>();
        String sql = "SELECT * FROM download_history ORDER BY id DESC";
        try (Connection conn = getConnection();
             Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery(sql)) {
            while (rs.next()) {
                DownloadHistoryItem item = mapItemFromRs(rs);
                if (Boolean.FALSE.equals(item.getFileExists())) {
                    missing.add(item);
                }
            }
        } catch (Exception e) {
            log.error("查询缺失文件记录失败!", e);
        }
        return missing;
    }

    @Override
    public List<DownloadHistoryItem> getNonMp3Records() {
        List<DownloadHistoryItem> nonMp3List = new ArrayList<>();
        String sql = "SELECT * FROM download_history ORDER BY id DESC";
        try (Connection conn = getConnection();
             Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery(sql)) {
            while (rs.next()) {
                DownloadHistoryItem item = mapItemFromRs(rs);
                String fpath = item.getFilePath();
                if (fpath == null || !fpath.toLowerCase().endsWith(".mp3")) {
                    nonMp3List.add(item);
                }
            }
        } catch (Exception e) {
            log.error("查询非 MP3 记录失败!", e);
        }
        return nonMp3List;
    }

    @Override
    public int cleanNonMp3Records() {
        String sql = "DELETE FROM download_history WHERE file_path NOT LIKE '%.mp3' AND file_path NOT LIKE '%.MP3'";
        try (Connection conn = getConnection();
             Statement stmt = conn.createStatement()) {
            return stmt.executeUpdate(sql);
        } catch (Exception e) {
            log.error("清理非 MP3 记录异常", e);
            return 0;
        }
    }

    @Override
    public int cleanMissingRecords() {
        List<DownloadHistoryItem> missing = getMissingRecords();
        int count = 0;
        for (DownloadHistoryItem item : missing) {
            if (deleteRecord(item.getId())) {
                count++;
            }
        }
        return count;
    }

    // ==========================================
    // 6. 文件夹浏览与曲库同步
    // ==========================================
    @Override
    public List<Map<String, String>> getFolderRoots() {
        List<Map<String, String>> roots = new ArrayList<>();
        Map<String, String> defaultRoot = new HashMap<>();
        defaultRoot.put("name", "下载主目录");
        defaultRoot.put("path", downloadPath);
        defaultRoot.put("type", "primary");
        roots.add(defaultRoot);
        return roots;
    }

    @Override
    public List<FolderItemDTO> listFolderContents(String folderPath) {
        List<FolderItemDTO> result = new ArrayList<>();
        if (folderPath == null || folderPath.trim().isEmpty()) {
            return result;
        }

        File dir = resolveFile(folderPath);
        if (!dir.exists() || !dir.isDirectory() || isIgnoredDirectory(dir)) {
            return result;
        }

        // 预加载所有有效数据库记录供元数据毫秒级比对
        Map<String, DownloadHistoryItem> dbMap = new HashMap<>();
        String sql = "SELECT * FROM download_history ORDER BY id DESC";
        try (Connection conn = getConnection();
             Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery(sql)) {
            while (rs.next()) {
                DownloadHistoryItem item = mapItemFromRs(rs);
                if (item.getFilePath() != null) {
                    dbMap.put(item.getFilePath(), item);
                }
            }
        } catch (Exception ignored) {}

        File[] files = dir.listFiles();
        if (files == null) return result;

        List<FolderItemDTO> dirList = new ArrayList<>();
        List<FolderItemDTO> fileList = new ArrayList<>();

        for (File f : files) {
            if (f.getName().startsWith(".")) continue;
            if (f.isDirectory()) {
                if (isIgnoredDirectory(f)) continue;
                int trackCount = countMp3FilesRecursive(f);
                FolderItemDTO dto = new FolderItemDTO();
                dto.setName(f.getName());
                dto.setPath(f.getAbsolutePath());
                dto.setHostPath(toHostPath(f));
                dto.setDirectory(true);
                dto.setTrackCount(trackCount);
                dirList.add(dto);
            } else if (f.isFile() && f.getName().toLowerCase().endsWith(".mp3")) {
                FolderItemDTO dto = new FolderItemDTO();
                dto.setName(f.getName());
                dto.setPath(f.getAbsolutePath());
                dto.setHostPath(toHostPath(f));
                dto.setDirectory(false);
                dto.setSize(f.length());

                DownloadHistoryItem dbItem = dbMap.get(f.getAbsolutePath());
                if (dbItem != null) {
                    dto.setSongName(dbItem.getSongName());
                    dto.setArtist(dbItem.getArtist());
                    dto.setAlbum(dbItem.getAlbum());
                    dto.setSongId(dbItem.getSongId());
                    dto.setHistoryId(dbItem.getId());
                } else {
                    com.wyy.utils.TagUtils.TagInfo tag = com.wyy.utils.TagUtils.readTags(f);
                    dto.setSongName(tag.getTitle() != null ? tag.getTitle() : f.getName());
                    dto.setArtist(tag.getArtist() != null ? tag.getArtist() : "未知歌手");
                    dto.setAlbum(tag.getAlbum() != null ? tag.getAlbum() : dir.getName());
                }
                String relPath = toRelativePath(f.getAbsolutePath());
                String playPath = relPath.isEmpty() ? f.getAbsolutePath() : relPath;
                try {
                    dto.setStreamUrl("/v3/history/stream?path=" + java.net.URLEncoder.encode(playPath, "UTF-8"));
                } catch (Exception e) {
                    dto.setStreamUrl("/v3/history/stream?path=" + playPath);
                }
                fileList.add(dto);
            }
        }

        dirList.sort((a, b) -> a.getName().compareToIgnoreCase(b.getName()));
        fileList.sort((a, b) -> a.getName().compareToIgnoreCase(b.getName()));

        result.addAll(dirList);
        result.addAll(fileList);
        return result;
    }

    public int countMp3FilesRecursive(File dir) {
        if (dir == null || isIgnoredDirectory(dir)) return 0;
        File[] files = dir.listFiles();
        if (files == null) return 0;
        int count = 0;
        for (File f : files) {
            if (f.isDirectory()) {
                if (!isIgnoredDirectory(f)) {
                    count += countMp3FilesRecursive(f);
                }
            } else if (f.isFile() && f.getName().toLowerCase().endsWith(".mp3")) {
                count++;
            }
        }
        return count;
    }

    @Override
    public List<DownloadHistoryItem> getFolderTracks(String folderPath, boolean recursive) {
        List<DownloadHistoryItem> tracks = new ArrayList<>();
        if (folderPath == null || folderPath.trim().isEmpty()) return tracks;

        File dir = resolveFile(folderPath);
        if (!dir.exists() || !dir.isDirectory() || isIgnoredDirectory(dir)) return tracks;

        List<File> mp3Files = new ArrayList<>();
        collectMp3Files(dir, mp3Files, recursive);

        Map<String, DownloadHistoryItem> dbMap = new HashMap<>();
        String sql = "SELECT * FROM download_history ORDER BY id DESC";
        try (Connection conn = getConnection();
             Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery(sql)) {
            while (rs.next()) {
                DownloadHistoryItem item = mapItemFromRs(rs);
                if (item.getFilePath() != null) {
                    dbMap.put(item.getFilePath(), item);
                }
            }
        } catch (Exception ignored) {}

        for (File f : mp3Files) {
            DownloadHistoryItem item = dbMap.get(f.getAbsolutePath());
            if (item == null) {
                com.wyy.utils.TagUtils.TagInfo tag = com.wyy.utils.TagUtils.readTags(f);
                item = new DownloadHistoryItem();
                item.setId(0L);
                item.setSongId(0L);
                item.setSongName(tag.getTitle() != null ? tag.getTitle() : f.getName());
                item.setArtist(tag.getArtist() != null ? tag.getArtist() : "未知歌手");
                item.setAlbum(tag.getAlbum() != null ? tag.getAlbum() : dir.getName());
                item.setFilePath(f.getAbsolutePath());
                item.setRelativePath(toRelativePath(f.getAbsolutePath()));
                item.setHostFilePath(toHostPath(f));
                item.setFileSize(f.length());
                item.setQuality("local");
                item.setStatus("SUCCESS");
                item.setFileExists(true);
            }
            tracks.add(item);
        }
        return tracks;
    }

    protected void collectMp3Files(File dir, List<File> list, boolean recursive) {
        if (dir == null || isIgnoredDirectory(dir)) return;
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (f.isDirectory() && recursive) {
                if (!isIgnoredDirectory(f)) {
                    collectMp3Files(f, list, true);
                }
            } else if (f.isFile()) {
                String n = f.getName().toLowerCase();
                if (n.endsWith(".mp3") || n.endsWith(".flac") || n.endsWith(".wav") ||
                    n.endsWith(".m4a") || n.endsWith(".aac") || n.endsWith(".ape") ||
                    n.endsWith(".ogg") || n.endsWith(".dsf") || n.endsWith(".dff")) {
                    list.add(f);
                }
            }
        }
    }

    @Override
    public Map<String, Object> scanFiles() {
        return scanExternalLibraries();
    }

    @Override
    public synchronized Map<String, Object> scanExternalLibraries() {
        int scannedFiles = 0;
        int addedCount = 0;
        List<String> targetDirs = new ArrayList<>();

        if (externalLibraryPaths != null && !externalLibraryPaths.trim().isEmpty()) {
            String[] parts = externalLibraryPaths.split("[,;]");
            for (String p : parts) {
                if (p != null && !p.trim().isEmpty()) {
                    targetDirs.add(p.trim());
                }
            }
        }

        if (targetDirs.isEmpty()) {
            targetDirs.add(downloadPath);
        }

        for (String dirPath : targetDirs) {
            File dirFile = new File(dirPath);
            if (!dirFile.exists() || !dirFile.isDirectory()) {
                log.warn("⚠️ 跳过不存在的外部曲库目录: {}", dirPath);
                continue;
            }

            List<File> audioFiles = new ArrayList<>();
            collectAudioFiles(dirFile, audioFiles);
            scannedFiles += audioFiles.size();

            for (File file : audioFiles) {
                if (file.length() == 0) continue; // 过滤 0 字节空文件
                String absPath = file.getAbsolutePath();
                com.wyy.utils.TagUtils.TagInfo info = com.wyy.utils.TagUtils.readTags(file);
                String songName = (info.getTitle() != null && !info.getTitle().isEmpty()) ? info.getTitle() : file.getName();
                String artist = (info.getArtist() != null && !info.getArtist().isEmpty()) ? info.getArtist() : "未知歌手";
                String album = (info.getAlbum() != null && !info.getAlbum().isEmpty()) ? info.getAlbum() : "外部导入曲库";
                String quality = (info.getQuality() != null && !info.getQuality().isEmpty()) ? info.getQuality() : "standard";

                if (!isFilePathExistsInDb(absPath)) {
                    long newId = addRecord(null, songName, artist, album, absPath, file.length(), quality, "SUCCESS");
                    if (newId > 0) {
                        addedCount++;
                    }
                } else {
                    // 若已存在但在早期导入时未能识别歌手/专辑，或存在假无损，自动修复补全与音质纠偏！
                    updateMissingMetadataIfPresent(absPath, songName, artist, album, quality);
                }
            }
        }

        Map<String, Object> result = new HashMap<>();
        result.put("scannedFiles", scannedFiles);
        result.put("addedCount", addedCount);
        result.put("configuredDirs", targetDirs);
        log.info("📂 多目录外部曲库扫描完成: 扫描 {} 个文件，成功新录入 {} 首到数据库", scannedFiles, addedCount);
        return result;
    }

    protected void collectAudioFiles(File dir, List<File> list) {
        if (dir == null || isIgnoredDirectory(dir)) return;
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (f.isDirectory()) {
                if (!isIgnoredDirectory(f)) {
                    collectAudioFiles(f, list);
                }
            } else if (f.isFile()) {
                String name = f.getName().toLowerCase();
                // 扫描主流音频格式 (.mp3, .flac, .wav, .m4a, .aac, .ape, .ogg, .dsf, .dff)
                if (name.endsWith(".mp3") || name.endsWith(".flac") || name.endsWith(".wav") ||
                    name.endsWith(".m4a") || name.endsWith(".aac") || name.endsWith(".ape") ||
                    name.endsWith(".ogg") || name.endsWith(".dsf") || name.endsWith(".dff")) {
                    list.add(f);
                }
            }
        }
    }

    protected boolean isFilePathExistsInDb(String filePath) {
        String relPath = toRelativePath(filePath);
        String legacyHostPath = remapPathInsideRoot(filePath, externalLibraryContainerPath, externalLibraryHostPath);
        String sql = "SELECT COUNT(*) FROM download_history WHERE file_path = ? OR file_path = ? OR file_path = ?";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            pstmt.setString(1, filePath);
            pstmt.setString(2, relPath);
            pstmt.setString(3, legacyHostPath);
            try (ResultSet rs = pstmt.executeQuery()) {
                if (rs.next()) {
                    return rs.getInt(1) > 0;
                }
            }
        } catch (Exception e) {
            log.error("检查文件路径是否已存在失败", e);
        }
        return false;
    }

    protected void updateMissingMetadataIfPresent(String filePath, String songName, String artist, String album, String quality) {
        String relPath = toRelativePath(filePath);
        // 自动纠偏：更新歌手（若原为未知）、更新专辑（若原为外部导入曲库）、更新真实物理音质（若原为假无损或空）
        String sql = "UPDATE download_history SET song_name = ?, " +
                     "artist = CASE WHEN (artist = '未知歌手' OR artist = '' OR artist IS NULL) AND ? != '未知歌手' THEN ? ELSE artist END, " +
                     "album = CASE WHEN (album = '外部导入曲库' OR album = '' OR album IS NULL) AND ? != '外部导入曲库' THEN ? ELSE album END, " +
                     "quality = ? " +
                     "WHERE (file_path = ? OR file_path = ?)";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            pstmt.setString(1, songName);
            pstmt.setString(2, artist);
            pstmt.setString(3, artist);
            pstmt.setString(4, album);
            pstmt.setString(5, album);
            pstmt.setString(6, quality);
            pstmt.setString(7, filePath);
            pstmt.setString(8, relPath);
            pstmt.executeUpdate();
        } catch (Exception e) {
            log.warn("更新历史元数据与音质失败: filePath={}", filePath, e);
        }
    }

    public boolean isIgnoredDirectory(File dir) {
        if (dir == null || !dir.exists() || !dir.isDirectory()) return false;
        if (dir.getName().startsWith(".")) return true;
        // 1. 物理标记 .musicignore 文件
        File ignoreMarker = new File(dir, ".musicignore");
        if (ignoreMarker.exists()) return true;

        // 2. 数据库 ignored_folders 忽略黑名单（包含自身或任一祖先路径）
        String abs = dir.getAbsolutePath();
        synchronized (ignoredFolderSet) {
            for (String ignored : ignoredFolderSet) {
                if (abs.equals(ignored) || abs.startsWith(ignored + File.separator) || abs.startsWith(ignored + "/")) {
                    return true;
                }
            }
        }
        return false;
    }

    @Override
    public int importUntrackedFiles() {
        List<DownloadHistoryItem> tracks = getFolderTracks(downloadPath, true);
        int imported = 0;
        for (DownloadHistoryItem item : tracks) {
            if (item != null && item.getFilePath() != null) {
                long id = addRecord(null, item.getSongName(), "未知歌手", "本地导入", item.getFilePath(), item.getFileSize(), "unknown", "SUCCESS");
                if (id > 0) imported++;
            }
        }
        return imported;
    }

    @Override
    public boolean ignoreFolder(String folderPath) {
        if (folderPath == null || folderPath.trim().isEmpty()) return false;
        ignoredFolderSet.add(folderPath.trim());
        String sql = "INSERT INTO ignored_folders (folder_path, created_at) VALUES (?, CURRENT_TIMESTAMP)";
        try (Connection conn = getConnection();
             PreparedStatement pstmt = conn.prepareStatement(sql)) {
            pstmt.setString(1, folderPath.trim());
            return pstmt.executeUpdate() > 0;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public boolean deleteFolder(String folderPath) {
        if (folderPath == null || folderPath.trim().isEmpty()) return false;
        File dir = resolveFile(folderPath);
        if (dir.exists() && dir.isDirectory()) {
            return org.springframework.util.FileSystemUtils.deleteRecursively(dir);
        }
        return false;
    }

    @Override
    public FolderCheckDTO checkFolder(String folderPath) {
        String targetPath = (folderPath == null || folderPath.trim().isEmpty()) ? downloadPath : folderPath;
        File dir = resolveFile(targetPath);
        FolderCheckDTO check = new FolderCheckDTO();
        check.setPath(targetPath);
        check.setHostPath(toHostPath(dir));
        check.setFolderName(dir.getName());
        check.setRoot(dir.getAbsolutePath().equals(new File(downloadPath).getAbsolutePath()));
        if (dir.exists() && dir.isDirectory()) {
            File[] files = dir.listFiles();
            if (files != null) {
                check.setTotalFiles((int) Arrays.stream(files).filter(File::isFile).count());
                check.setTotalDirs((int) Arrays.stream(files).filter(File::isDirectory).count());
            }
        }
        return check;
    }

    @Override
    public Set<Long> getAllDownloadedSongIds() {
        Set<Long> ids = new HashSet<>();
        String sql = "SELECT DISTINCT song_id FROM download_history WHERE song_id IS NOT NULL AND status = 'SUCCESS' AND file_size > 0";
        try (Connection conn = getConnection();
             Statement stmt = conn.createStatement();
             ResultSet rs = stmt.executeQuery(sql)) {
            while (rs.next()) {
                ids.add(rs.getLong("song_id"));
            }
        } catch (Exception e) {
            log.error("查询全部已下载歌曲 ID 异常", e);
        }
        return ids;
    }

    @Override
    public boolean isSongDownloaded(Long songId) {
        if (songId == null || songId <= 0) return false;
        DownloadHistoryItem item = findLocalFileBySongId(songId);
        return item != null && Boolean.TRUE.equals(item.getFileExists()) && item.getFileSize() != null && item.getFileSize() > 0;
    }

    @Override
    public void migrateLegacyIdsFileIfPresent(String basePath) {
        // 兼容迁移历史文本 ID 记录
    }

    // ==========================================
    // 内部通用映射与路径解析工具方法
    // ==========================================
    protected DownloadHistoryItem mapItemFromRs(ResultSet rs) throws SQLException {
        DownloadHistoryItem item = new DownloadHistoryItem();
        item.setId(rs.getLong("id"));
        long songId = rs.getLong("song_id");
        item.setSongId(rs.wasNull() ? null : songId);
        item.setSongName(rs.getString("song_name"));
        item.setArtist(rs.getString("artist"));
        item.setAlbum(rs.getString("album"));
        String fpath = rs.getString("file_path");
        File resolved = resolveFile(fpath);
        String relPath = toRelativePath(fpath);
        item.setFilePath(resolved.getAbsolutePath());
        item.setRelativePath(relPath);
        item.setHostFilePath(toHostPath(resolved));
        item.setFileSize(rs.getLong("file_size"));
        item.setQuality(rs.getString("quality"));
        item.setStatus(rs.getString("status"));
        item.setCreatedAt(rs.getString("created_at"));
        try {
            String src = rs.getString("source");
            item.setSource(StringUtils.defaultIfBlank(src, "netease"));
        } catch (SQLException ignored) {
            item.setSource("netease");
        }
        try {
            item.setLyricSource(rs.getString("lyric_source"));
        } catch (SQLException ignored) {
        }

        boolean fileExists;
        if (storageService != null) {
            fileExists = storageService.checkFileExists(resolved, item.getStatus());
        } else {
            fileExists = resolved.exists() && resolved.isFile() && resolved.length() > 0;
        }
        item.setFileExists(fileExists);
        return item;
    }

    public File resolveFile(String savedPath) {
        if (savedPath == null || savedPath.isEmpty()) return new File("");
        savedPath = safeUrlDecode(savedPath);

        if (externalLibraryContainerPath != null && !externalLibraryContainerPath.trim().isEmpty()) {
            int extIdx = savedPath.indexOf(externalLibraryContainerPath);
            if (extIdx > 0) {
                savedPath = savedPath.substring(extIdx);
            }
        }
        if (hostDownloadPath != null && !hostDownloadPath.isEmpty() && savedPath.startsWith(hostDownloadPath)) {
            String sub = savedPath.substring(hostDownloadPath.length());
            if (sub.startsWith("/") || sub.startsWith("\\")) sub = sub.substring(1);
            savedPath = sub;
        }

        savedPath = remapPathInsideRoot(savedPath, externalLibraryHostPath, externalLibraryContainerPath);
        File directFile = new File(savedPath);
        if (directFile.isAbsolute() && directFile.exists()) {
            return directFile;
        }
        File relativeFile = new File(downloadPath, savedPath);
        if (relativeFile.exists()) {
            return relativeFile;
        }
        return directFile.isAbsolute() ? directFile : relativeFile;
    }

    public String toRelativePath(String fullPath) {
        if (fullPath == null || fullPath.isEmpty()) return "";
        if (!fullPath.startsWith("/") && !fullPath.startsWith("\\") && !fullPath.contains(":")) {
            return fullPath;
        }
        try {
            File root = new File(downloadPath).getCanonicalFile();
            File file = new File(fullPath).getCanonicalFile();
            String rootPath = root.getAbsolutePath();
            String filePath = file.getAbsolutePath();
            if (filePath.startsWith(rootPath)) {
                String rel = filePath.substring(rootPath.length());
                if (rel.startsWith("/") || rel.startsWith("\\")) {
                    rel = rel.substring(1);
                }
                return rel;
            }
        } catch (Exception ignored) {}
        return fullPath;
    }

    public String toHostPath(File file) {
        if (file == null) return "";
        String absPath = file.getAbsolutePath();
        if (externalLibraryContainerPath != null && !externalLibraryContainerPath.trim().isEmpty()
                && externalLibraryHostPath != null && !externalLibraryHostPath.trim().isEmpty()) {
            String externalHostPath = remapPathInsideRoot(absPath, externalLibraryContainerPath, externalLibraryHostPath);
            if (!externalHostPath.equals(absPath)) {
                return externalHostPath;
            }
        }
        String rel = toRelativePath(absPath);
        if (!rel.isEmpty() && hostDownloadPath != null && !hostDownloadPath.trim().isEmpty()) {
            return new File(hostDownloadPath, rel).getAbsolutePath();
        }
        return absPath;
    }

    protected String remapPathInsideRoot(String path, String sourceRoot, String targetRoot) {
        if (path == null || sourceRoot == null || sourceRoot.trim().isEmpty()
                || targetRoot == null || targetRoot.trim().isEmpty()) {
            return path;
        }
        try {
            String canonicalPath = new File(path).getCanonicalPath();
            String canonicalSourceRoot = new File(sourceRoot).getCanonicalPath();
            if (canonicalPath.equals(canonicalSourceRoot)) {
                return new File(targetRoot).getPath();
            }
            String sourcePrefix = canonicalSourceRoot.endsWith(File.separator)
                    ? canonicalSourceRoot : canonicalSourceRoot + File.separator;
            if (canonicalPath.startsWith(sourcePrefix)) {
                String sub = canonicalPath.substring(sourcePrefix.length());
                return new File(targetRoot, sub).getPath();
            }
        } catch (Exception ignored) {}
        return path;
    }

    public static String safeUrlDecode(String str) {
        if (str == null || !str.contains("%")) return str;
        try {
            return java.net.URLDecoder.decode(str.replace("+", "%2B"), "UTF-8");
        } catch (Exception e) {
            return str;
        }
    }

    public static String stripTrackBrackets(String name) {
        if (name == null) return "";
        return name.replaceAll("\\(.*?\\)|\\[.*?\\]|\\{.*?\\}|（.*?）|【.*?】", "").trim();
    }

    public static String normalizeTrackName(String name) {
        return stripTrackBrackets(name).toLowerCase();
    }

    public static boolean isArtistMatch(String a1, String a2) {
        return com.wyy.utils.ArtistMatchUtils.isArtistMatch(a1, a2);
    }

    protected boolean isAudioFile(String name) {
        if (name == null) return false;
        String lower = name.toLowerCase();
        return lower.endsWith(".mp3") || lower.endsWith(".flac") || lower.endsWith(".m4a") || lower.endsWith(".wav");
    }

    protected String formatSize(long size) {
        if (size <= 0) return "0 B";
        final String[] units = new String[]{"B", "KB", "MB", "GB", "TB"};
        int digitGroups = (int) (Math.log10(size) / Math.log10(1024));
        return new java.text.DecimalFormat("#,##0.00").format(size / Math.pow(1024, digitGroups)) + " " + units[digitGroups];
    }

    // ==========================================
    // 7. 本地专属自建歌单 (Local Playlists - 支持按邮箱多租户隔离)
    // ==========================================
    public static String getFavoritesPlaylistId(String userEmail, boolean authEnabled, boolean isAdmin) {
        if (!authEnabled || isAdmin || StringUtils.isBlank(userEmail)) {
            return "local_favorites";
        }
        try {
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("MD5");
            byte[] digest = md.digest(userEmail.trim().toLowerCase().getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder("local_fav_");
            for (int i = 0; i < 6; i++) {
                sb.append(String.format("%02x", digest[i]));
            }
            return sb.toString();
        } catch (Exception e) {
            return "local_fav_" + Math.abs(userEmail.hashCode());
        }
    }

    public List<Map<String, Object>> listLocalPlaylists() {
        return listLocalPlaylists(null, true, false);
    }

    public List<Map<String, Object>> listLocalPlaylists(String userEmail, boolean isAdmin, boolean authEnabled) {
        List<Map<String, Object>> list = new ArrayList<>();
        String cleanEmail = StringUtils.isNotBlank(userEmail) ? userEmail.trim().toLowerCase() : null;

        if (authEnabled && !isAdmin && cleanEmail != null) {
            // 🌟 访客模式：确保自动初始化属于访客个人的专属红心歌单
            String userFavId = getFavoritesPlaylistId(cleanEmail, true, false);
            String initFavSql = "INSERT OR IGNORE INTO local_playlists (id, name, cover_url, user_email) " +
                    "VALUES (?, '本地我喜欢的音乐', '/favicon.png', ?)";
            try (Connection conn = getConnection();
                 PreparedStatement initPs = conn.prepareStatement(initFavSql)) {
                initPs.setString(1, userFavId);
                initPs.setString(2, cleanEmail);
                initPs.executeUpdate();
            } catch (Exception e) {
                log.warn("初始化访客专属红心歌单失败: user={}", cleanEmail, e);
            }
        }

        String sql;
        if (!authEnabled || cleanEmail == null) {
            // 全局无鉴权模式：全量可见
            sql = "SELECT p.id, p.name, p.cover_url, p.created_at, p.user_email, COUNT(t.id) as track_count " +
                    "FROM local_playlists p " +
                    "LEFT JOIN local_playlist_tracks t ON p.id = t.playlist_id " +
                    "GROUP BY p.id, p.name, p.cover_url, p.created_at, p.user_email " +
                    "ORDER BY CASE WHEN p.id = 'local_favorites' THEN 0 ELSE 1 END, p.created_at DESC";
        } else if (isAdmin) {
            // 管理员：可见自身歌单 + 历史未绑定邮箱的歌单 + 系统主红心
            sql = "SELECT p.id, p.name, p.cover_url, p.created_at, p.user_email, COUNT(t.id) as track_count " +
                    "FROM local_playlists p " +
                    "LEFT JOIN local_playlist_tracks t ON p.id = t.playlist_id " +
                    "WHERE LOWER(p.user_email) = ? OR p.user_email IS NULL OR p.id = 'local_favorites' " +
                    "GROUP BY p.id, p.name, p.cover_url, p.created_at, p.user_email " +
                    "ORDER BY CASE WHEN p.id = 'local_favorites' THEN 0 ELSE 1 END, p.created_at DESC";
        } else {
            // 普通访客：仅可见绑定自身邮箱的本地歌单
            String userFavId = getFavoritesPlaylistId(cleanEmail, true, false);
            sql = "SELECT p.id, p.name, p.cover_url, p.created_at, p.user_email, COUNT(t.id) as track_count " +
                    "FROM local_playlists p " +
                    "LEFT JOIN local_playlist_tracks t ON p.id = t.playlist_id " +
                    "WHERE LOWER(p.user_email) = ? " +
                    "GROUP BY p.id, p.name, p.cover_url, p.created_at, p.user_email " +
                    "ORDER BY CASE WHEN p.id = '" + userFavId + "' THEN 0 ELSE 1 END, p.created_at DESC";
        }

        try (Connection conn = getConnection();
             PreparedStatement ps = conn.prepareStatement(sql)) {
            if (authEnabled && cleanEmail != null) {
                ps.setString(1, cleanEmail);
            }
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> map = new HashMap<>();
                    map.put("id", rs.getString("id"));
                    String name = rs.getString("name");
                    if (name != null && (name.startsWith("❤️ ") || name.startsWith("❤️"))) {
                        name = name.replaceFirst("^❤️\\s*", "");
                    }
                    map.put("name", name);
                    map.put("coverImgUrl", rs.getString("cover_url"));
                    map.put("trackCount", rs.getInt("track_count"));
                    map.put("isLocal", true);
                    map.put("subscribed", false);
                    map.put("createdAt", rs.getString("created_at"));
                    map.put("userEmail", rs.getString("user_email"));
                    list.add(map);
                }
            }
        } catch (Exception e) {
            log.error("查询本地歌单列表失败", e);
        }
        return list;
    }

    public boolean createLocalPlaylist(String id, String name, String coverUrl) {
        return createLocalPlaylist(id, name, coverUrl, null);
    }

    public boolean createLocalPlaylist(String id, String name, String coverUrl, String userEmail) {
        String sql = "INSERT INTO local_playlists (id, name, cover_url, user_email) VALUES (?, ?, ?, ?)";
        try (Connection conn = getConnection();
             PreparedStatement ps = conn.prepareStatement(sql)) {
            ps.setString(1, id);
            ps.setString(2, name);
            ps.setString(3, coverUrl);
            ps.setString(4, StringUtils.isNotBlank(userEmail) ? userEmail.trim().toLowerCase() : null);
            return ps.executeUpdate() > 0;
        } catch (Exception e) {
            log.error("创建本地歌单失败: id={}, name={}, email={}", id, name, userEmail, e);
            return false;
        }
    }

    public boolean isPlaylistOwnerOrAdmin(String playlistId, String userEmail, boolean isAdmin, boolean authEnabled) {
        if (!authEnabled || isAdmin) {
            return true;
        }
        if (StringUtils.isBlank(playlistId) || StringUtils.isBlank(userEmail)) {
            return false;
        }
        String cleanEmail = userEmail.trim().toLowerCase();
        String userFavId = getFavoritesPlaylistId(cleanEmail, true, false);
        if (playlistId.equals(userFavId)) {
            return true;
        }
        String sql = "SELECT user_email FROM local_playlists WHERE id = ?";
        try (Connection conn = getConnection();
             PreparedStatement ps = conn.prepareStatement(sql)) {
            ps.setString(1, playlistId);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    String owner = rs.getString("user_email");
                    return owner != null && owner.trim().equalsIgnoreCase(cleanEmail);
                }
            }
        } catch (Exception e) {
            log.error("检查本地歌单归属权限失败: plId={}, email={}", playlistId, userEmail, e);
        }
        return false;
    }

    public boolean deleteLocalPlaylist(String id) {
        return deleteLocalPlaylist(id, null, true, false);
    }

    public boolean deleteLocalPlaylist(String id, String userEmail, boolean isAdmin, boolean authEnabled) {
        if ("local_favorites".equals(id) || (id != null && id.startsWith("local_fav_"))) {
            log.warn("禁止删除系统内置或专属红心歌单: {}", id);
            return false;
        }
        if (!isPlaylistOwnerOrAdmin(id, userEmail, isAdmin, authEnabled)) {
            log.warn("无权删除非自己名下的歌单: id={}, userEmail={}", id, userEmail);
            return false;
        }
        String delTracksSql = "DELETE FROM local_playlist_tracks WHERE playlist_id = ?";
        String delPlSql = "DELETE FROM local_playlists WHERE id = ?";
        try (Connection conn = getConnection()) {
            conn.setAutoCommit(false);
            try (PreparedStatement ps1 = conn.prepareStatement(delTracksSql);
                 PreparedStatement ps2 = conn.prepareStatement(delPlSql)) {
                ps1.setString(1, id);
                ps1.executeUpdate();
                ps2.setString(1, id);
                ps2.executeUpdate();
                conn.commit();
                return true;
            } catch (Exception e) {
                conn.rollback();
                throw e;
            } finally {
                conn.setAutoCommit(true);
            }
        } catch (Exception e) {
            log.error("删除本地歌单失败: id={}", id, e);
            return false;
        }
    }

    public boolean addTrackToLocalPlaylist(String playlistId, Long historyId, String songName, String artist, String filePath, String coverUrl) {
        if (StringUtils.isBlank(playlistId) || StringUtils.isBlank(songName)) {
            return false;
        }
        String cleanSongName = songName.trim();
        String cleanArtist = StringUtils.isNotBlank(artist) ? artist.trim() : null;

        // 🌟 1. 幂等去重检查：该歌单下若已存在相同曲目（同 historyId、同 filePath、或同名同歌手/同名但旧数据缺失歌手）
        String checkSql = "SELECT id, artist, file_path, cover_url FROM local_playlist_tracks WHERE playlist_id = ? AND (" +
                "(? IS NOT NULL AND history_id = ?) OR " +
                "(? IS NOT NULL AND ? != '' AND file_path = ?) OR " +
                "(song_name = ? AND (artist = ? OR artist IS NULL OR ? IS NULL OR artist = '未知歌手' OR artist = '未知' OR artist = ''))" +
                ") ORDER BY id ASC LIMIT 1";

        try (Connection conn = getConnection()) {
            Long existingId = null;
            String existingArtist = null;
            String existingFilePath = null;
            String existingCover = null;

            try (PreparedStatement checkPs = conn.prepareStatement(checkSql)) {
                checkPs.setObject(1, playlistId);
                checkPs.setObject(2, historyId);
                checkPs.setObject(3, historyId);
                checkPs.setString(4, filePath);
                checkPs.setString(5, filePath);
                checkPs.setString(6, filePath);
                checkPs.setString(7, cleanSongName);
                checkPs.setString(8, cleanArtist);
                checkPs.setString(9, cleanArtist);
                try (ResultSet rs = checkPs.executeQuery()) {
                    if (rs.next()) {
                        existingId = rs.getLong("id");
                        existingArtist = rs.getString("artist");
                        existingFilePath = rs.getString("file_path");
                        existingCover = rs.getString("cover_url");
                    }
                }
            }

            if (existingId != null) {
                // 已存在，若新传入的信息更完整（例如纠正了"未知歌手"或补充了物理文件路径/封面），做增量补充更新
                boolean needUpdate = false;
                if (StringUtils.isNotBlank(cleanArtist) && ("未知歌手".equals(existingArtist) || "未知".equals(existingArtist) || StringUtils.isBlank(existingArtist))) {
                    needUpdate = true;
                }
                if (StringUtils.isNotBlank(filePath) && StringUtils.isBlank(existingFilePath)) {
                    needUpdate = true;
                }
                if (StringUtils.isNotBlank(coverUrl) && StringUtils.isBlank(existingCover)) {
                    needUpdate = true;
                }
                if (needUpdate) {
                    String updateSql = "UPDATE local_playlist_tracks SET " +
                            "artist = COALESCE(NULLIF(?, ''), artist), " +
                            "file_path = COALESCE(NULLIF(?, ''), file_path), " +
                            "cover_url = COALESCE(NULLIF(?, ''), cover_url) " +
                            "WHERE id = ?";
                    try (PreparedStatement updPs = conn.prepareStatement(updateSql)) {
                        updPs.setString(1, StringUtils.isNotBlank(cleanArtist) && !"未知歌手".equals(cleanArtist) ? cleanArtist : null);
                        updPs.setString(2, filePath);
                        updPs.setString(3, coverUrl);
                        updPs.setLong(4, existingId);
                        updPs.executeUpdate();
                    }
                }
                return true;
            }

            // 2. 插入全新曲目
            String sql = "INSERT INTO local_playlist_tracks (playlist_id, history_id, song_name, artist, file_path, cover_url) VALUES (?, ?, ?, ?, ?, ?)";
            try (PreparedStatement ps = conn.prepareStatement(sql)) {
                ps.setString(1, playlistId);
                ps.setObject(2, historyId);
                ps.setString(3, cleanSongName);
                ps.setString(4, cleanArtist);
                ps.setString(5, filePath);
                ps.setString(6, coverUrl);
                return ps.executeUpdate() > 0;
            }
        } catch (Exception e) {
            log.error("向本地歌单添加歌曲失败: plId={}, song={}", playlistId, songName, e);
            return false;
        }
    }

    public boolean removeTrackFromLocalPlaylist(String playlistId, Long trackId) {
        return removeTrackFromLocalPlaylist(playlistId, trackId, null, null);
    }

    public boolean removeTrackFromLocalPlaylist(String playlistId, Long trackId, String songName, String artist) {
        if (StringUtils.isBlank(playlistId)) return false;
        StringBuilder sql = new StringBuilder("DELETE FROM local_playlist_tracks WHERE playlist_id = ? AND (");
        List<Object> params = new ArrayList<>();
        params.add(playlistId);

        boolean hasCondition = false;
        if (trackId != null && trackId > 0) {
            sql.append("(id = ? OR history_id = ?)");
            params.add(trackId);
            params.add(trackId);
            hasCondition = true;
        }
        if (StringUtils.isNotBlank(songName)) {
            if (hasCondition) sql.append(" OR ");
            String cleanSong = songName.trim();
            String cleanAr = StringUtils.isNotBlank(artist) ? artist.trim() : null;
            if (cleanAr != null && !"未知歌手".equals(cleanAr) && !"未知".equals(cleanAr)) {
                sql.append("(song_name = ? AND (artist = ? OR artist = '未知歌手' OR artist = '未知' OR artist IS NULL))");
                params.add(cleanSong);
                params.add(cleanAr);
            } else {
                sql.append("song_name = ?");
                params.add(cleanSong);
            }
            hasCondition = true;
        }
        sql.append(")");

        if (!hasCondition) return false;

        try (Connection conn = getConnection();
             PreparedStatement ps = conn.prepareStatement(sql.toString())) {
            for (int i = 0; i < params.size(); i++) {
                ps.setObject(i + 1, params.get(i));
            }
            return ps.executeUpdate() > 0;
        } catch (Exception e) {
            log.error("从本地歌单移除歌曲失败: plId={}, trackId={}, song={}", playlistId, trackId, songName, e);
            return false;
        }
    }

    public List<Map<String, Object>> getLocalPlaylistTracks(String playlistId) {
        List<Map<String, Object>> list = new ArrayList<>();
        String sql = "SELECT id, history_id, song_name, artist, file_path, cover_url, created_at " +
                "FROM local_playlist_tracks WHERE playlist_id = ? ORDER BY id ASC";
        try (Connection conn = getConnection();
             PreparedStatement ps = conn.prepareStatement(sql)) {
            ps.setString(1, playlistId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> map = new HashMap<>();
                    long autoId = rs.getLong("id");
                    Long historyId = rs.getObject("history_id") != null ? rs.getLong("history_id") : null;
                    String filePath = rs.getString("file_path");
                    String songName = rs.getString("song_name");
                    String artist = rs.getString("artist");
                    String coverUrl = rs.getString("cover_url");

                    // 🌟 若本地关联路径为空，自动从 download_history 中反查是否已完成落盘
                    if ((org.apache.commons.lang3.StringUtils.isBlank(filePath) || historyId == null) && org.apache.commons.lang3.StringUtils.isNotBlank(songName)) {
                        com.wyy.models.dtos.DownloadHistoryItem found = findLocalFileBySongOrName(historyId, songName, artist);
                        if (found != null && org.apache.commons.lang3.StringUtils.isNotBlank(found.getFilePath())) {
                            filePath = found.getFilePath();
                            historyId = found.getId();
                            try (PreparedStatement updatePs = conn.prepareStatement("UPDATE local_playlist_tracks SET file_path = ?, history_id = ? WHERE id = ?")) {
                                updatePs.setString(1, filePath);
                                updatePs.setObject(2, historyId);
                                updatePs.setLong(3, autoId);
                                updatePs.executeUpdate();
                            } catch (Exception updateEx) {
                                log.warn("回写更新本地歌单曲目物理文件失败: id={}", autoId, updateEx);
                            }
                        }
                    }

                    boolean isPhysicalLocal = org.apache.commons.lang3.StringUtils.isNotBlank(filePath) && resolveFile(filePath) != null && resolveFile(filePath).exists();

                    map.put("id", autoId);
                    map.put("historyId", historyId);
                    map.put("name", songName);
                    map.put("artist", artist);
                    map.put("filePath", filePath);
                    map.put("cover", coverUrl);
                    map.put("picUrl", coverUrl);
                    map.put("isLocal", isPhysicalLocal);
                    Map<String, Object> arMap = new HashMap<>();
                    arMap.put("name", artist != null ? artist : "未知");
                    map.put("ar", List.of(arMap));
                    Map<String, Object> alMap = new HashMap<>();
                    alMap.put("name", "本地歌单");
                    alMap.put("picUrl", coverUrl);
                    map.put("al", alMap);
                    if (isPhysicalLocal && historyId != null && historyId > 0) {
                        map.put("url", "/v3/stream?historyId=" + historyId);
                    } else if (isPhysicalLocal && filePath != null) {
                        map.put("url", "/v3/stream?path=" + filePath);
                    }
                    list.add(map);
                }
            }
        } catch (Exception e) {
            log.error("查询本地歌单曲目明细失败: plId={}", playlistId, e);
        }
        return list;
    }
}
