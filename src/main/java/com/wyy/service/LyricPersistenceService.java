package com.wyy.service;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

import org.apache.commons.lang3.StringUtils;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import com.wyy.dao.IHistoryStorageRepository;
import com.wyy.models.dtos.DownloadHistoryItem;
import com.wyy.utils.LyricUtils;

import lombok.AllArgsConstructor;
import lombok.Getter;
import lombok.extern.slf4j.Slf4j;

/**
 * Persists, reads, overrides, and clears LRC lyric files alongside writable audio files
 * or in `${download.path}/.lyrics` for read-only external libraries, synced with `download_history.lyric_source`.
 */
@Service
@Slf4j
public class LyricPersistenceService {

    @Value("${download.path:}")
    private String downloadPath;

    @Value("${external.library.container.path:/media/external}")
    private String externalContainerPath;

    @Autowired(required = false)
    private IHistoryStorageRepository downloadHistoryDAO;

    @Getter
    @AllArgsConstructor
    public static class LyricReadResult {
        private final boolean cleared;
        private final String lyric;
        private final String lyricSource;

        public boolean hasValidLyric() {
            return !cleared && StringUtils.isNotBlank(lyric);
        }
    }

    public LyricReadResult readPersistedLyric(Long songId, DownloadHistoryItem localItem) {
        if (localItem != null && "none".equalsIgnoreCase(StringUtils.trimToEmpty(localItem.getLyricSource()))) {
            return new LyricReadResult(true, "", "none");
        }
        Path songMarker = resolveSongNoneMarkerPath(songId);
        if (songMarker != null && Files.exists(songMarker)) {
            return new LyricReadResult(true, "", "none");
        }

        // 1. Check override file (.lyrics/h_{id}.lrc or .lyrics/s_{songId}.lrc)
        Path overridePath = resolveOverrideLrcPath(localItem, songId);
        String overrideContent = readValidLrcFile(overridePath);
        if (StringUtils.isNotBlank(overrideContent)) {
            String src = localItem != null && StringUtils.isNotBlank(localItem.getLyricSource())
                    ? localItem.getLyricSource()
                    : "manual";
            return new LyricReadResult(false, overrideContent, src);
        }

        // 2. Check sidecar .lrc next to audio file
        Path sidecarPath = resolveSidecarLrcPath(localItem);
        String sidecarContent = readValidLrcFile(sidecarPath);
        if (StringUtils.isNotBlank(sidecarContent)) {
            String src = localItem != null && StringUtils.isNotBlank(localItem.getLyricSource())
                    ? localItem.getLyricSource()
                    : "local";
            return new LyricReadResult(false, sidecarContent, src);
        }

        return new LyricReadResult(false, "", null);
    }

    public boolean saveLyric(Long songId, DownloadHistoryItem localItem, String lyricContent, String lyricSource) {
        String sanitized = LyricUtils.sanitizeLyric(lyricContent);
        if (LyricUtils.isPlaceholderOrEmpty(sanitized)) {
            return false;
        }
        String effectiveSource = StringUtils.isNotBlank(lyricSource) ? lyricSource.trim() : "manual";

        try {
            // Remove any prior clear marker for this songId
            Path songMarker = resolveSongNoneMarkerPath(songId);
            if (songMarker != null) {
                Files.deleteIfExists(songMarker);
            }

            if (localItem != null) {
                Path sidecar = resolveSidecarLrcPath(localItem);
                Path override = resolveOverrideLrcPath(localItem, songId);
                if (sidecar != null && isWritableTarget(sidecar, localItem)) {
                    Files.createDirectories(sidecar.getParent());
                    Files.writeString(sidecar, sanitized, StandardCharsets.UTF_8);
                    if (override != null) {
                        Files.deleteIfExists(override);
                    }
                } else if (override != null) {
                    Files.createDirectories(override.getParent());
                    Files.writeString(override, sanitized, StandardCharsets.UTF_8);
                }

                if (downloadHistoryDAO != null && localItem.getId() != null) {
                    downloadHistoryDAO.updateLyricSource(localItem.getId(), effectiveSource);
                    localItem.setLyricSource(effectiveSource);
                }
                return true;
            }

            if (songId != null && songId > 0) {
                Path songOverride = resolveSongOverrideLrcPath(songId);
                if (songOverride != null) {
                    Files.createDirectories(songOverride.getParent());
                    Files.writeString(songOverride, sanitized, StandardCharsets.UTF_8);
                    return true;
                }
            }
        } catch (Exception e) {
            log.warn("落盘保存歌词失败: songId={}, msg={}", songId, e.getMessage());
        }
        return false;
    }

    public boolean clearLyric(Long songId, DownloadHistoryItem localItem) {
        try {
            if (localItem != null) {
                Path sidecar = resolveSidecarLrcPath(localItem);
                if (sidecar != null && isWritableTarget(sidecar, localItem)) {
                    Files.deleteIfExists(sidecar);
                }
                Path override = resolveOverrideLrcPath(localItem, songId);
                if (override != null) {
                    Files.deleteIfExists(override);
                }
                if (downloadHistoryDAO != null && localItem.getId() != null) {
                    downloadHistoryDAO.updateLyricSource(localItem.getId(), "none");
                    localItem.setLyricSource("none");
                }
            }
            if (songId != null && songId > 0) {
                Path songOverride = resolveSongOverrideLrcPath(songId);
                if (songOverride != null) {
                    Files.deleteIfExists(songOverride);
                }
                if (localItem == null) {
                    Path marker = resolveSongNoneMarkerPath(songId);
                    if (marker != null) {
                        Files.createDirectories(marker.getParent());
                        Files.writeString(marker, "none", StandardCharsets.UTF_8);
                    }
                }
            }
            return true;
        } catch (Exception e) {
            log.warn("清除本地歌词失败: songId={}, msg={}", songId, e.getMessage());
            return false;
        }
    }

    Path resolveSidecarLrcPath(DownloadHistoryItem localItem) {
        if (localItem == null || StringUtils.isBlank(localItem.getFilePath())) {
            return null;
        }
        String filePath = localItem.getFilePath().trim();
        int lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
        int lastDot = filePath.lastIndexOf('.');
        if (lastDot > lastSlash && lastDot > 0) {
            return Paths.get(filePath.substring(0, lastDot) + ".lrc");
        }
        return Paths.get(filePath + ".lrc");
    }

    Path resolveOverrideLrcPath(DownloadHistoryItem localItem, Long songId) {
        if (StringUtils.isBlank(downloadPath)) {
            return null;
        }
        if (localItem != null && localItem.getId() != null && localItem.getId() > 0) {
            return Paths.get(downloadPath, ".lyrics", "h_" + localItem.getId() + ".lrc");
        }
        return resolveSongOverrideLrcPath(songId);
    }

    private Path resolveSongOverrideLrcPath(Long songId) {
        if (StringUtils.isBlank(downloadPath) || songId == null || songId <= 0) {
            return null;
        }
        return Paths.get(downloadPath, ".lyrics", "s_" + songId + ".lrc");
    }

    private Path resolveSongNoneMarkerPath(Long songId) {
        if (StringUtils.isBlank(downloadPath) || songId == null || songId <= 0) {
            return null;
        }
        return Paths.get(downloadPath, ".lyrics", "s_" + songId + ".none");
    }

    private boolean isWritableTarget(Path sidecar, DownloadHistoryItem localItem) {
        if (sidecar == null || localItem == null) return false;
        String rawPath = StringUtils.defaultString(localItem.getFilePath());
        if (StringUtils.isNotBlank(externalContainerPath) && rawPath.startsWith(externalContainerPath)) {
            return false;
        }
        File parent = sidecar.toFile().getParentFile();
        if (parent != null && parent.exists() && !parent.canWrite()) {
            return false;
        }
        return StringUtils.isBlank(downloadPath) || isInsideDir(sidecar, Paths.get(downloadPath));
    }

    private boolean isInsideDir(Path target, Path baseDir) {
        try {
            Path normBase = baseDir.toAbsolutePath().normalize();
            Path normTarget = target.toAbsolutePath().normalize();
            return normTarget.startsWith(normBase);
        } catch (Exception e) {
            return false;
        }
    }

    private String readValidLrcFile(Path path) {
        if (path == null || !Files.exists(path) || !Files.isRegularFile(path)) {
            return null;
        }
        try {
            String raw = Files.readString(path, StandardCharsets.UTF_8);
            String clean = LyricUtils.sanitizeLyric(raw);
            return LyricUtils.hasValidTimestampedLyrics(clean) ? clean : null;
        } catch (Exception e) {
            return null;
        }
    }
}
