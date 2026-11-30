package com.wyy.utils;

import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Utility helpers for validating and sanitizing LRC lyric content.
 */
public final class LyricUtils {

    private static final Pattern LRC_TIMESTAMP_PATTERN =
            Pattern.compile("\\[\\d{1,3}:\\d{2}(?:[.:]\\d{1,3}(?:-\\d+)?)?\\]");

    private static final Pattern LRC_TEXT_LINE_PATTERN =
            Pattern.compile("\\[\\d{1,3}:\\d{2}(?:[.:]\\d{1,3}(?:-\\d+)?)?\\]\\s*\\S+");

    private static final Pattern TRAILING_PUNCT_PATTERN =
            Pattern.compile("[\\s。.!！]+$");

    private LyricUtils() {
    }

    /**
     * Returns true when the lyric text is blank, timestamp-only, or a placeholder such as "[00:00.00]暂无歌词".
     */
    public static boolean isPlaceholderOrEmpty(String lyric) {
        if (lyric == null || lyric.trim().isEmpty()) {
            return true;
        }
        String stripped = LRC_TIMESTAMP_PATTERN.matcher(lyric).replaceAll("").trim();
        if (stripped.isEmpty()) {
            return true;
        }
        String normalized = TRAILING_PUNCT_PATTERN.matcher(stripped).replaceAll("").toLowerCase(Locale.ROOT);
        return normalized.isEmpty()
                || "暂无歌词".equals(normalized)
                || "no lyrics".equals(normalized)
                || "no lyrics available".equals(normalized);
    }

    /**
     * Returns an empty string for placeholder/blank lyrics; otherwise returns the original lyric text (BOM stripped).
     */
    public static String sanitizeLyric(String lyric) {
        if (lyric == null) {
            return "";
        }
        String cleaned = lyric.startsWith("\uFEFF") ? lyric.substring(1) : lyric;
        return isPlaceholderOrEmpty(cleaned) ? "" : cleaned;
    }

    /**
     * Checks whether the lyric text contains at least one timestamped non-empty lyric line and is not a placeholder.
     */
    public static boolean hasValidTimestampedLyrics(String lyric) {
        String sanitized = sanitizeLyric(lyric);
        return !sanitized.isEmpty() && LRC_TEXT_LINE_PATTERN.matcher(sanitized).find();
    }
}
