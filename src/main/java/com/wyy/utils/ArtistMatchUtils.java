package com.wyy.utils;

import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Utility for artist name normalization, bilingual alias expansion, and folder/filename matching.
 */
public final class ArtistMatchUtils {

    private static final Pattern ARTIST_SPLIT_PATTERN =
            Pattern.compile("(?i)[/,;；、&×]+|\\bfeat\\.?\\b|\\bft\\.?\\b");

    private static final Set<String> GENERIC_ARTISTS = Set.of(
            "未知", "未知歌手", "unknown", "unknown artist", "various", "various artists", "群星"
    );

    private static final Set<String> GENERIC_PATH_SEGMENTS = Set.of(
            "media", "music", "external", "下载音乐", "歌单", "专辑", "__曲库__",
            "users", "downloads", "tmp", "var", "app", "opt"
    );

    private static final Map<String, Set<String>> ALIAS_MAP = buildAliasMap();

    private ArtistMatchUtils() {
    }

    private static Map<String, Set<String>> buildAliasMap() {
        List<List<String>> groups = List.of(
                List.of("周杰伦", "jay chou"),
                List.of("陈奕迅", "eason chan"),
                List.of("林俊杰", "jj lin"),
                List.of("邓紫棋", "g.e.m.", "g.e.m.邓紫棋", "g.e.m"),
                List.of("王菲", "faye wong"),
                List.of("五月天", "mayday"),
                List.of("张学友", "jacky cheung"),
                List.of("刘德华", "andy lau"),
                List.of("蔡依林", "jolin tsai"),
                List.of("王力宏", "leehom wang"),
                List.of("陶喆", "david tao"),
                List.of("梁静茹", "fish leong"),
                List.of("孙燕姿", "stefanie sun"),
                List.of("蔡健雅", "tanya chua"),
                List.of("张惠妹", "a-mei", "amei"),
                List.of("莫文蔚", "karen mok"),
                List.of("林忆莲", "sandy lam"),
                List.of("张国荣", "leslie cheung"),
                List.of("许嵩", "vae"),
                List.of("汪苏泷", "silence wang"),
                List.of("薛之谦", "joker xue"),
                List.of("林宥嘉", "yoga lin"),
                List.of("田馥甄", "hebe tien"),
                List.of("李荣浩", "ronghao li"),
                List.of("毛不易", "buyi mao"),
                List.of("朴树", "pu shu"),
                List.of("李宗盛", "jonathan lee"),
                List.of("周华健", "emil chau", "wakin chau"),
                List.of("任贤齐", "richie jen"),
                List.of("米津玄师", "kenshi yonezu"),
                List.of("ヨルシカ", "yorushika", "夜鹿")
        );

        Map<String, Set<String>> map = new HashMap<>();
        for (List<String> group : groups) {
            Set<String> normalizedGroup = new HashSet<>();
            for (String alias : group) {
                normalizedGroup.add(alias.toLowerCase(Locale.ROOT));
            }
            Set<String> immutableGroup = Collections.unmodifiableSet(normalizedGroup);
            for (String alias : immutableGroup) {
                map.put(alias, immutableGroup);
            }
        }
        return Collections.unmodifiableMap(map);
    }

    /**
     * Expands an artist string (including multi-artist separators) into lowercase tokens and known aliases.
     */
    public static Set<String> expandAliases(String rawArtist) {
        if (rawArtist == null || rawArtist.trim().isEmpty()) {
            return Collections.emptySet();
        }
        Set<String> expanded = new HashSet<>();
        String[] parts = ARTIST_SPLIT_PATTERN.split(rawArtist);
        for (String part : parts) {
            String token = part.trim().toLowerCase(Locale.ROOT);
            if (token.isEmpty() || GENERIC_ARTISTS.contains(token)) {
                continue;
            }
            expanded.add(token);
            Set<String> aliases = ALIAS_MAP.get(token);
            if (aliases != null) {
                expanded.addAll(aliases);
            }
        }
        return expanded;
    }

    /**
     * Matches two artist strings considering multi-artist lists and Chinese/English aliases.
     */
    public static boolean isArtistMatch(String a1, String a2) {
        if (a1 == null || a2 == null) {
            return false;
        }
        String s1 = a1.trim().toLowerCase(Locale.ROOT);
        String s2 = a2.trim().toLowerCase(Locale.ROOT);
        if (s1.isEmpty() || s2.isEmpty()) {
            return false;
        }
        if (s1.contains(s2) || s2.contains(s1)) {
            return true;
        }
        Set<String> set1 = expandAliases(a1);
        Set<String> set2 = expandAliases(a2);
        if (set1.isEmpty() || set2.isEmpty()) {
            return false;
        }
        for (String t1 : set1) {
            for (String t2 : set2) {
                if (t1.equals(t2)) {
                    return true;
                }
                if (t1.length() >= 2 && t2.length() >= 2 && (t1.contains(t2) || t2.contains(t1))) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Checks whether any candidate file path (parent folders or filename artist prefix) matches the target artist.
     */
    public static boolean isPathMatchingArtist(String targetArtist, String... paths) {
        Set<String> aliases = expandAliases(targetArtist);
        if (aliases.isEmpty() || paths == null) {
            return false;
        }
        for (String path : paths) {
            if (path == null || path.trim().isEmpty()) {
                continue;
            }
            String normalizedPath = path.replace('\\', '/');
            String[] segments = normalizedPath.split("/");
            int lastIdx = segments.length - 1;
            for (int i = 0; i < segments.length; i++) {
                String seg = segments[i].trim().toLowerCase(Locale.ROOT);
                if (seg.isEmpty()) {
                    continue;
                }
                if (i < lastIdx) {
                    if (GENERIC_PATH_SEGMENTS.contains(seg)) {
                        continue;
                    }
                    if (matchesAnyAlias(seg, aliases)) {
                        return true;
                    }
                } else {
                    // For filename, check artist prefix before '-' (e.g. "周杰伦-给我一首歌的时间.mp3")
                    int dashIdx = seg.indexOf('-');
                    if (dashIdx > 0) {
                        String artistPrefix = seg.substring(0, dashIdx).trim();
                        if (matchesAnyAlias(artistPrefix, aliases)) {
                            return true;
                        }
                    }
                }
            }
        }
        return false;
    }

    /**
     * Returns true if targetArtist matches localArtist OR matches the local file's folder/filename artist prefix.
     */
    public static boolean isArtistOrPathMatch(String targetArtist, String localArtist, String filePath, String relativePath) {
        return isArtistMatch(targetArtist, localArtist)
                || isPathMatchingArtist(targetArtist, filePath, relativePath);
    }

    private static boolean matchesAnyAlias(String segment, Set<String> aliases) {
        for (String alias : aliases) {
            if (alias.length() < 2) {
                continue;
            }
            if (segment.equals(alias) || segment.contains(alias)) {
                return true;
            }
        }
        return false;
    }
}
