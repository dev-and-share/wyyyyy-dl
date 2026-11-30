package com.wyy.service;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

import org.apache.commons.lang3.StringUtils;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import com.alibaba.fastjson.JSON;
import com.alibaba.fastjson.JSONArray;
import com.alibaba.fastjson.JSONObject;
import com.wyy.utils.ArtistMatchUtils;
import com.wyy.utils.HttpClientUtil;
import com.wyy.utils.LyricUtils;

import lombok.AllArgsConstructor;
import lombok.Getter;
import lombok.extern.slf4j.Slf4j;

/**
 * Fallback lyric resolver when NetEase returns empty or placeholder ("[00:00.00]暂无歌词") lyrics.
 * Queries Kugou (direct search + song hash lookup), NetEase catalog, and LRCLIB synced lyrics.
 */
@Service
@Slf4j
public class OnlineLyricFallbackService {

    private static final String KUGOU_SEARCH_URL = "http://krcs.kugou.com/search";
    private static final String KUGOU_SONG_SEARCH_URL = "http://mobilecdn.kugou.com/api/v3/search/song";
    private static final String KUGOU_DOWNLOAD_URL = "http://krcs.kugou.com/download";
    private static final String LRCLIB_SEARCH_URL = "https://lrclib.net/api/search";
    private static final long CACHE_TTL_MS = 30 * 60 * 1000L;
    private static final long NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1000L;

    @Autowired(required = false)
    private NeteaseAPIService neteaseAPIService;

    @Autowired(required = false)
    private LyricPersistenceService lyricPersistenceService;

    @Autowired(required = false)
    private com.wyy.dao.IHistoryStorageRepository downloadHistoryDAO;

    private final ConcurrentHashMap<String, CacheEntry> cache = new ConcurrentHashMap<>();

    @Getter
    @AllArgsConstructor
    public static class LyricResult {
        private final String lyric;
        private final String tlyric;
        private final String source;
    }

    @Getter
    @AllArgsConstructor
    public static class LyricCandidate {
        private final String candidateId;
        private final String source;
        private final String title;
        private final String artist;
        private final long durationMs;
        private final String tag;
        private final String preview;
        private final String lyric;
        private final String tlyric;
    }

    private static final class CacheEntry {
        final LyricResult result;
        final long expiresAt;

        CacheEntry(LyricResult result, long expiresAt) {
            this.result = result;
            this.expiresAt = expiresAt;
        }
    }

    /**
     * Resolves fallback lyrics online by track title, artist, and optional duration.
     */
    public LyricResult findFallbackLyric(Long songId, String title, String artist, long durationMs) {
        if (StringUtils.isBlank(title)) {
            return null;
        }
        String cleanTitle = cleanQueryTitle(title);
        String cleanArtist = resolvePreferredArtistKeyword(artist);
        String cacheKey = (songId != null ? songId : 0L) + "|" + cleanTitle.toLowerCase(Locale.ROOT)
                + "|" + cleanArtist.toLowerCase(Locale.ROOT);

        CacheEntry cached = cache.get(cacheKey);
        long now = System.currentTimeMillis();
        if (cached != null && cached.expiresAt > now) {
            return cached.result;
        }

        if (lyricPersistenceService != null) {
            com.wyy.models.dtos.DownloadHistoryItem preLocal =
                    (downloadHistoryDAO != null && songId != null && songId > 0)
                            ? downloadHistoryDAO.findLocalFileBySongId(songId)
                            : null;
            LyricPersistenceService.LyricReadResult persisted =
                    lyricPersistenceService.readPersistedLyric(songId, preLocal);
            if (persisted.isCleared()) {
                return null;
            }
            if (persisted.hasValidLyric()) {
                return new LyricResult(persisted.getLyric(), null, persisted.getLyricSource());
            }
        }

        LyricResult resolved = fetchFromKugou(cleanTitle, cleanArtist, artist, durationMs);
        if (resolved == null) {
            resolved = fetchFromNeteaseCatalog(songId, cleanTitle, cleanArtist, artist);
        }
        if (resolved == null) {
            resolved = fetchFromLrclib(cleanTitle, cleanArtist, artist, durationMs);
        }

        long ttl = resolved != null ? CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS;
        if (cache.size() > 2000) {
            cache.clear();
        }
        cache.put(cacheKey, new CacheEntry(resolved, now + ttl));
        return resolved;
    }

    public void invalidateCache(Long songId, String title, String artist) {
        if (songId != null && songId > 0) {
            cache.keySet().removeIf(k -> k.startsWith(songId + "|"));
        }
        if (StringUtils.isNotBlank(title)) {
            String cleanTitle = cleanQueryTitle(title).toLowerCase(Locale.ROOT);
            cache.keySet().removeIf(k -> k.contains("|" + cleanTitle + "|"));
        }
    }

    public void updateCache(Long songId, String title, String artist, LyricResult result) {
        if (StringUtils.isBlank(title)) return;
        String cleanTitle = cleanQueryTitle(title);
        String cleanArtist = resolvePreferredArtistKeyword(artist);
        String cacheKey = (songId != null ? songId : 0L) + "|" + cleanTitle.toLowerCase(Locale.ROOT)
                + "|" + cleanArtist.toLowerCase(Locale.ROOT);
        cache.put(cacheKey, new CacheEntry(result, System.currentTimeMillis() + CACHE_TTL_MS));
    }

    /**
     * Searches multiple online lyric candidates across Kugou (keyword + hash), NetEase catalog, and LRCLIB.
     */
    public List<LyricCandidate> searchCandidates(Long songId, String title, String artist, long durationMs) {
        List<LyricCandidate> results = new ArrayList<>();
        if (StringUtils.isBlank(title)) {
            return results;
        }
        String cleanTitle = cleanQueryTitle(title);
        String cleanArtist = resolvePreferredArtistKeyword(artist);
        String effectiveArtist = StringUtils.isNotBlank(artist) ? artist : cleanArtist;

        // 1. Kugou candidates (keyword search + song-hash fallback, up to 4 valid decoded lyrics)
        try {
            List<ScoredCandidate> scored = collectScoredKugouCandidates(cleanTitle, cleanArtist, effectiveArtist, durationMs);
            int limit = Math.min(5, scored.size());
            for (int i = 0; i < limit && results.size() < 4; i++) {
                JSONObject cand = scored.get(i).candidate;
                String cleanLrc = downloadKugouCandidate(cand);
                if (cleanLrc == null) continue;
                results.add(new LyricCandidate(
                        "kugou:" + cand.getString("id"),
                        "kugou",
                        StringUtils.defaultIfBlank(cand.getString("song"), cleanTitle),
                        StringUtils.defaultIfBlank(cand.getString("singer"), effectiveArtist),
                        cand.getLongValue("duration"),
                        StringUtils.defaultIfBlank(cand.getString("product_from"), "酷狗歌词"),
                        buildLyricPreview(cleanLrc),
                        cleanLrc,
                        null
                ));
            }
        } catch (Exception e) {
            log.debug("搜索酷狗候选歌词失败: title={}, msg={}", cleanTitle, e.getMessage());
        }

        // 2. NetEase catalog candidates (up to 2)
        if (neteaseAPIService != null && neteaseAPIService.checkReady()) {
            try {
                String keyword = StringUtils.isNotBlank(cleanArtist) ? (cleanTitle + " " + cleanArtist) : cleanTitle;
                String searchResp = neteaseAPIService.searchMusic(keyword, 5, 0, 1);
                JSONObject root = StringUtils.isNotBlank(searchResp) ? JSON.parseObject(searchResp) : null;
                JSONObject result = root != null ? root.getJSONObject("result") : null;
                JSONArray songs = result != null ? result.getJSONArray("songs") : null;
                if (songs != null) {
                    int neAdded = 0;
                    for (int i = 0; i < songs.size() && neAdded < 2; i++) {
                        JSONObject song = songs.getJSONObject(i);
                        if (song == null) continue;
                        Long candId = song.getLong("id");
                        if (candId == null || candId <= 0 || candId.equals(songId)) continue;
                        String lrcResp = neteaseAPIService.getLyric(candId);
                        JSONObject lrcJson = StringUtils.isNotBlank(lrcResp) ? JSON.parseObject(lrcResp) : null;
                        String rawLrc = lrcJson != null && lrcJson.getJSONObject("lrc") != null
                                ? lrcJson.getJSONObject("lrc").getString("lyric") : "";
                        String cleanLrc = LyricUtils.sanitizeLyric(rawLrc);
                        if (!LyricUtils.hasValidTimestampedLyrics(cleanLrc)) continue;

                        String tlyric = lrcJson.containsKey("tlyric") && lrcJson.getJSONObject("tlyric") != null
                                ? LyricUtils.sanitizeLyric(lrcJson.getJSONObject("tlyric").getString("lyric")) : null;
                        if (StringUtils.isBlank(tlyric)) tlyric = null;

                        results.add(new LyricCandidate(
                                "netease:" + candId,
                                "netease_search",
                                StringUtils.defaultIfBlank(song.getString("name"), cleanTitle),
                                extractNeteaseArtists(song),
                                song.getLongValue("dt"),
                                "网易云曲库",
                                buildLyricPreview(cleanLrc),
                                cleanLrc,
                                tlyric
                        ));
                        neAdded++;
                    }
                }
            } catch (Exception e) {
                log.debug("搜索网易云候选歌词失败: title={}, msg={}", cleanTitle, e.getMessage());
            }
        }

        // 3. LRCLIB synced candidates (up to 2)
        try {
            List<LyricCandidate> lrcLibCandidates = searchLrclibCandidates(cleanTitle, effectiveArtist, durationMs);
            for (int i = 0; i < lrcLibCandidates.size() && i < 2; i++) {
                results.add(lrcLibCandidates.get(i));
            }
        } catch (Exception e) {
            log.debug("搜索 LRCLIB 候选歌词失败: title={}, msg={}", cleanTitle, e.getMessage());
        }

        return results;
    }

    static String buildLyricPreview(String lrc) {
        if (StringUtils.isBlank(lrc)) return "";
        List<String> lines = new ArrayList<>();
        for (String rawLine : lrc.split("\\r?\\n")) {
            String stripped = rawLine.replaceAll("\\[\\d{1,3}:\\d{2}(?:[.:]\\d{1,3}(?:-\\d+)?)?\\]", "").trim();
            if (stripped.isEmpty() || stripped.startsWith("[")) continue;
            lines.add(stripped);
            if (lines.size() >= 3) break;
        }
        return String.join(" / ", lines);
    }

    protected String httpGet(String url, Map<String, String> params) throws Exception {
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36");
        return HttpClientUtil.executeGet(url, headers, params);
    }

    private LyricResult fetchFromKugou(String cleanTitle, String queryArtist, String rawArtist, long durationMs) {
        try {
            String effectiveArtist = StringUtils.isNotBlank(rawArtist) ? rawArtist : queryArtist;
            List<ScoredCandidate> scored = collectScoredKugouCandidates(cleanTitle, queryArtist, effectiveArtist, durationMs);
            if (scored.isEmpty()) {
                return null;
            }
            int maxAttempts = Math.min(3, scored.size());
            for (int i = 0; i < maxAttempts; i++) {
                ScoredCandidate sc = scored.get(i);
                if (sc.score < -1500) {
                    break;
                }
                JSONObject cand = sc.candidate;
                String cleanLrc = downloadKugouCandidate(cand);
                if (cleanLrc != null) {
                    log.info("🎵 [LyricFallback->Kugou] 命中兜底歌词: 《{}》({}) -> cand={}, dur={}ms",
                            cleanTitle, effectiveArtist, cand.getString("song"), cand.getLongValue("duration"));
                    return new LyricResult(cleanLrc, null, "kugou");
                }
            }
        } catch (Exception e) {
            log.debug("酷狗歌词兜底查询异常: title={}, artist={}, msg={}", cleanTitle, rawArtist, e.getMessage());
        }
        return null;
    }

    private List<ScoredCandidate> collectScoredKugouCandidates(
            String cleanTitle, String queryArtist, String effectiveArtist, long durationMs) throws Exception {
        String keyword = StringUtils.isNotBlank(queryArtist) ? (cleanTitle + " " + queryArtist) : cleanTitle;
        Map<String, ScoredCandidate> mergedById = new LinkedHashMap<>();

        Map<String, String> searchParams = new LinkedHashMap<>();
        searchParams.put("ver", "1");
        searchParams.put("man", "yes");
        searchParams.put("client", "mobi");
        searchParams.put("keyword", keyword);
        if (durationMs > 0) {
            searchParams.put("duration", String.valueOf(durationMs));
        }
        addKugouCandidatesFromResponse(httpGet(KUGOU_SEARCH_URL, searchParams), cleanTitle, effectiveArtist, durationMs, mergedById);

        List<ScoredCandidate> initial = new ArrayList<>(mergedById.values());
        initial.sort(Comparator.comparingInt((ScoredCandidate s) -> s.score).reversed());
        if (!initial.isEmpty() && initial.get(0).score >= 0) {
            return initial;
        }

        // Two-step fallback via Kugou song search -> hash -> krcs (bypasses shielded keyword search like Jay Chou tracks)
        JSONArray songInfos = queryKugouSongInfos(keyword);
        if ((songInfos == null || songInfos.isEmpty()) && StringUtils.isNotBlank(queryArtist)) {
            songInfos = queryKugouSongInfos(cleanTitle);
        }
        if (songInfos != null && !songInfos.isEmpty()) {
            List<ScoredCandidate> scoredSongs = new ArrayList<>();
            for (int i = 0; i < songInfos.size(); i++) {
                JSONObject s = songInfos.getJSONObject(i);
                if (s == null || StringUtils.isBlank(s.getString("hash"))) continue;
                int score = scoreMetadataMatch(
                        cleanTitle,
                        effectiveArtist,
                        durationMs,
                        s.getString("songname"),
                        s.getString("singername"),
                        s.getLongValue("duration") * 1000L
                );
                scoredSongs.add(new ScoredCandidate(s, score));
            }
            scoredSongs.sort(Comparator.comparingInt((ScoredCandidate s) -> s.score).reversed());

            int hashLimit = Math.min(2, scoredSongs.size());
            for (int i = 0; i < hashLimit; i++) {
                ScoredCandidate sc = scoredSongs.get(i);
                if (sc.score < 500) break;
                Map<String, String> hashParams = new LinkedHashMap<>();
                hashParams.put("ver", "1");
                hashParams.put("man", "yes");
                hashParams.put("client", "mobi");
                hashParams.put("hash", sc.candidate.getString("hash"));
                addKugouCandidatesFromResponse(
                        httpGet(KUGOU_SEARCH_URL, hashParams), cleanTitle, effectiveArtist, durationMs, mergedById);
            }
        }

        List<ScoredCandidate> all = new ArrayList<>(mergedById.values());
        all.sort(Comparator.comparingInt((ScoredCandidate s) -> s.score).reversed());
        return all;
    }

    private JSONArray queryKugouSongInfos(String keyword) throws Exception {
        Map<String, String> params = new LinkedHashMap<>();
        params.put("format", "json");
        params.put("keyword", keyword);
        params.put("page", "1");
        params.put("pagesize", "6");
        String resp = httpGet(KUGOU_SONG_SEARCH_URL, params);
        JSONObject root = StringUtils.isNotBlank(resp) ? JSON.parseObject(resp) : null;
        JSONObject data = root != null ? root.getJSONObject("data") : null;
        return data != null ? data.getJSONArray("info") : null;
    }

    private void addKugouCandidatesFromResponse(
            String resp, String cleanTitle, String effectiveArtist, long durationMs,
            Map<String, ScoredCandidate> mergedById) {
        if (StringUtils.isBlank(resp)) return;
        JSONObject root = JSON.parseObject(resp);
        JSONArray candidates = root != null ? root.getJSONArray("candidates") : null;
        if (candidates == null || candidates.isEmpty()) return;
        for (int i = 0; i < candidates.size(); i++) {
            JSONObject cand = candidates.getJSONObject(i);
            if (cand == null) continue;
            String id = cand.getString("id");
            String accesskey = cand.getString("accesskey");
            if (StringUtils.isBlank(id) || StringUtils.isBlank(accesskey) || mergedById.containsKey(id)) continue;
            int score = scoreKugouCandidate(cand, cleanTitle, effectiveArtist, durationMs);
            mergedById.put(id, new ScoredCandidate(cand, score));
        }
    }

    private String downloadKugouCandidate(JSONObject cand) throws Exception {
        Map<String, String> dlParams = new LinkedHashMap<>();
        dlParams.put("ver", "1");
        dlParams.put("client", "mobi");
        dlParams.put("id", cand.getString("id"));
        dlParams.put("accesskey", cand.getString("accesskey"));
        dlParams.put("fmt", "lrc");
        dlParams.put("charset", "utf8");
        String dlResp = httpGet(KUGOU_DOWNLOAD_URL, dlParams);
        if (StringUtils.isBlank(dlResp)) return null;
        JSONObject dlJson = JSON.parseObject(dlResp);
        String b64 = dlJson != null ? dlJson.getString("content") : null;
        if (StringUtils.isBlank(b64)) return null;
        String rawLrc = new String(Base64.getDecoder().decode(b64.trim()), StandardCharsets.UTF_8);
        String cleanLrc = LyricUtils.sanitizeLyric(rawLrc);
        return LyricUtils.hasValidTimestampedLyrics(cleanLrc) ? cleanLrc : null;
    }

    private LyricResult fetchFromLrclib(String cleanTitle, String queryArtist, String rawArtist, long durationMs) {
        try {
            String effectiveArtist = StringUtils.isNotBlank(rawArtist) ? rawArtist : queryArtist;
            List<LyricCandidate> cands = searchLrclibCandidates(cleanTitle, effectiveArtist, durationMs);
            if (!cands.isEmpty()) {
                LyricCandidate best = cands.get(0);
                log.info("🎵 [LyricFallback->LRCLIB] 命中兜底歌词: 《{}》({}) -> cand={}, dur={}ms",
                        cleanTitle, effectiveArtist, best.getTitle(), best.getDurationMs());
                return new LyricResult(best.getLyric(), null, "lrclib");
            }
        } catch (Exception e) {
            log.debug("LRCLIB 歌词兜底查询异常: title={}, artist={}, msg={}", cleanTitle, rawArtist, e.getMessage());
        }
        return null;
    }

    private List<LyricCandidate> searchLrclibCandidates(String cleanTitle, String effectiveArtist, long durationMs) throws Exception {
        Map<String, String> params = new LinkedHashMap<>();
        if (StringUtils.isNotBlank(effectiveArtist)) {
            params.put("q", cleanTitle + " " + effectiveArtist);
        } else {
            params.put("track_name", cleanTitle);
        }
        String resp = httpGet(LRCLIB_SEARCH_URL, params);
        JSONArray arr = parseJsonArraySafe(resp);
        if ((arr == null || arr.isEmpty()) && StringUtils.isNotBlank(effectiveArtist)) {
            Map<String, String> retryParams = new LinkedHashMap<>();
            retryParams.put("track_name", cleanTitle);
            arr = parseJsonArraySafe(httpGet(LRCLIB_SEARCH_URL, retryParams));
        }
        if (arr == null || arr.isEmpty()) {
            return List.of();
        }

        List<ScoredLrclib> scored = new ArrayList<>();
        for (int i = 0; i < arr.size(); i++) {
            JSONObject item = arr.getJSONObject(i);
            if (item == null || item.getBooleanValue("instrumental")) continue;
            String synced = item.getString("syncedLyrics");
            String cleanLrc = LyricUtils.sanitizeLyric(synced);
            if (!LyricUtils.hasValidTimestampedLyrics(cleanLrc)) continue;

            long candDurMs = Math.round(item.getDoubleValue("duration") * 1000.0);
            String candTitle = StringUtils.defaultString(item.getString("trackName"));
            String candArtist = StringUtils.defaultString(item.getString("artistName"));
            int score = scoreMetadataMatch(cleanTitle, effectiveArtist, durationMs, candTitle, candArtist, candDurMs);
            if (score < 800) continue;

            scored.add(new ScoredLrclib(new LyricCandidate(
                    "lrclib:" + item.getString("id"),
                    "lrclib",
                    StringUtils.defaultIfBlank(candTitle, cleanTitle),
                    StringUtils.defaultIfBlank(candArtist, effectiveArtist),
                    candDurMs,
                    "LRCLIB",
                    buildLyricPreview(cleanLrc),
                    cleanLrc,
                    null
            ), score));
        }
        scored.sort(Comparator.comparingInt((ScoredLrclib s) -> s.score).reversed());
        List<LyricCandidate> out = new ArrayList<>();
        for (ScoredLrclib s : scored) {
            out.add(s.candidate);
        }
        return out;
    }

    private static JSONArray parseJsonArraySafe(String raw) {
        if (StringUtils.isBlank(raw) || !raw.trim().startsWith("[")) {
            return null;
        }
        try {
            return JSON.parseArray(raw);
        } catch (Exception ignored) {
            return null;
        }
    }

    private LyricResult fetchFromNeteaseCatalog(Long originalSongId, String cleanTitle, String queryArtist, String rawArtist) {
        if (neteaseAPIService == null || !neteaseAPIService.checkReady()) {
            return null;
        }
        try {
            String keyword = StringUtils.isNotBlank(queryArtist) ? (cleanTitle + " " + queryArtist) : cleanTitle;
            String searchResp = neteaseAPIService.searchMusic(keyword, 5, 0, 1);
            if (StringUtils.isBlank(searchResp)) {
                return null;
            }
            JSONObject root = JSON.parseObject(searchResp);
            JSONObject result = root != null ? root.getJSONObject("result") : null;
            JSONArray songs = result != null ? result.getJSONArray("songs") : null;
            if (songs == null || songs.isEmpty()) {
                return null;
            }

            String normTargetTitle = normalizeTitleForCompare(cleanTitle);
            String effectiveArtist = StringUtils.isNotBlank(rawArtist) ? rawArtist : queryArtist;

            for (int i = 0; i < songs.size(); i++) {
                JSONObject song = songs.getJSONObject(i);
                if (song == null) continue;
                Long candId = song.getLong("id");
                if (candId == null || candId <= 0 || candId.equals(originalSongId)) continue;

                String candTitle = song.getString("name");
                if (!normTargetTitle.equals(normalizeTitleForCompare(candTitle))) continue;

                String candArtist = extractNeteaseArtists(song);
                if (StringUtils.isNotBlank(effectiveArtist) && !ArtistMatchUtils.isArtistMatch(effectiveArtist, candArtist)) {
                    continue;
                }

                String lrcResp = neteaseAPIService.getLyric(candId);
                if (StringUtils.isBlank(lrcResp)) continue;
                JSONObject lrcJson = JSON.parseObject(lrcResp);
                String rawLrc = lrcJson != null && lrcJson.getJSONObject("lrc") != null
                        ? lrcJson.getJSONObject("lrc").getString("lyric") : "";
                String cleanLrc = LyricUtils.sanitizeLyric(rawLrc);
                if (LyricUtils.hasValidTimestampedLyrics(cleanLrc)) {
                    String tlyric = lrcJson.containsKey("tlyric") && lrcJson.getJSONObject("tlyric") != null
                            ? LyricUtils.sanitizeLyric(lrcJson.getJSONObject("tlyric").getString("lyric")) : null;
                    if (StringUtils.isBlank(tlyric)) tlyric = null;
                    log.info("🎵 [LyricFallback->NetEase] 命中官方同款曲目歌词: 《{}》({}) -> officialId={}",
                            cleanTitle, effectiveArtist, candId);
                    return new LyricResult(cleanLrc, tlyric, "netease_search");
                }
            }
        } catch (Exception e) {
            log.debug("网易云曲库歌词兜底查询异常: title={}, artist={}, msg={}", cleanTitle, rawArtist, e.getMessage());
        }
        return null;
    }

    static int scoreKugouCandidate(JSONObject cand, String targetTitle, String targetArtist, long targetDurationMs) {
        String candSong = StringUtils.defaultString(cand.getString("song"));
        String candSinger = StringUtils.defaultString(cand.getString("singer"));
        String productFrom = StringUtils.defaultString(cand.getString("product_from"));
        long candDur = cand.getLongValue("duration");

        int score = scoreMetadataMatch(targetTitle, targetArtist, targetDurationMs, candSong, candSinger, candDur);
        if (productFrom.contains("官方推荐")) {
            score += 1000;
        } else if (productFrom.contains("第三方")) {
            score += 200;
        }
        return score;
    }

    static int scoreMetadataMatch(
            String targetTitle, String targetArtist, long targetDurationMs,
            String candTitle, String candArtist, long candDurMs) {
        int score = 0;
        String safeCandTitle = StringUtils.defaultString(candTitle);
        String safeCandArtist = StringUtils.defaultString(candArtist);

        String normTarget = normalizeTitleForCompare(targetTitle);
        String normCand = normalizeTitleForCompare(safeCandTitle);
        if (!normTarget.isEmpty() && normTarget.equals(normCand)) {
            score += 1200;
        } else if (!normTarget.isEmpty() && normCand.contains(normTarget)) {
            score += 400;
        } else {
            score -= 1500;
        }

        if (StringUtils.isNotBlank(targetArtist)) {
            if (ArtistMatchUtils.isArtistMatch(targetArtist, safeCandArtist)) {
                score += 1000;
            } else {
                score -= 800;
            }
        }

        // Penalize instrumental/DJ/live/remix variants unless explicitly requested
        String lowerTitle = targetTitle.toLowerCase(Locale.ROOT);
        String lowerCand = safeCandTitle.toLowerCase(Locale.ROOT);
        String lowerSinger = safeCandArtist.toLowerCase(Locale.ROOT);
        if (!lowerTitle.contains("伴奏") && (lowerCand.contains("伴奏") || lowerSinger.contains("伴奏"))) {
            score -= 2000;
        }
        if (!lowerTitle.contains("dj") && (lowerCand.contains("dj") || lowerSinger.contains("dj"))) {
            score -= 1500;
        }
        boolean targetIsLive = lowerTitle.contains("live") || lowerTitle.contains("现场")
                || lowerTitle.contains("concert") || lowerTitle.contains("演唱会");
        boolean candIsLive = lowerCand.contains("live") || lowerCand.contains("现场")
                || lowerCand.contains("concert") || lowerCand.contains("演唱会");
        if (!targetIsLive && candIsLive) {
            score -= 1400;
        }
        if (!lowerTitle.contains("翻唱") && !lowerTitle.contains("cover")
                && (lowerCand.contains("翻唱") || lowerCand.contains("cover"))) {
            score -= 1200;
        }

        if (candDurMs > 0 && candDurMs < 60_000L) {
            // Short snippet/UGC clip (e.g. 30s)
            score -= 3000;
        } else if (candDurMs >= 60_000L) {
            score += 300;
        }

        if (targetDurationMs > 0 && candDurMs > 0) {
            long diff = Math.abs(candDurMs - targetDurationMs);
            if (diff <= 5_000L) {
                score += 1500;
            } else if (diff <= 15_000L) {
                score += 800;
            } else if (diff <= 30_000L) {
                score += 200;
            } else if (diff > 60_000L) {
                score -= 1200;
            }
        }
        return score;
    }

    private static String cleanQueryTitle(String title) {
        String s = title.trim();
        while (s.startsWith(".")) {
            s = s.substring(1).trim();
        }
        return s.replaceAll("\\(.*?\\)|\\[.*?\\]|（.*?）|【.*?】", "").trim();
    }

    private static String normalizeTitleForCompare(String title) {
        if (title == null) return "";
        return cleanQueryTitle(title).toLowerCase(Locale.ROOT).replaceAll("[\\s·・\\-_'\"’]", "");
    }

    private static String resolvePreferredArtistKeyword(String artist) {
        if (StringUtils.isBlank(artist)) {
            return "";
        }
        String first = artist.split("[/,;；、&]")[0].trim();
        Set<String> aliases = ArtistMatchUtils.expandAliases(first);
        // Prefer Chinese alias if available (more accurate on Kugou)
        for (String a : aliases) {
            if (a.codePoints().anyMatch(cp -> cp >= 0x4E00 && cp <= 0x9FFF)) {
                return a;
            }
        }
        return first;
    }

    private static String extractNeteaseArtists(JSONObject song) {
        JSONArray ar = song.getJSONArray("ar");
        if (ar == null) ar = song.getJSONArray("artists");
        if (ar == null || ar.isEmpty()) return "";
        List<String> names = new ArrayList<>();
        for (int i = 0; i < ar.size(); i++) {
            JSONObject obj = ar.getJSONObject(i);
            if (obj != null && StringUtils.isNotBlank(obj.getString("name"))) {
                names.add(obj.getString("name").trim());
            }
        }
        return String.join("/", names);
    }

    private static final class ScoredCandidate {
        final JSONObject candidate;
        final int score;

        ScoredCandidate(JSONObject candidate, int score) {
            this.candidate = candidate;
            this.score = score;
        }
    }

    private static final class ScoredLrclib {
        final LyricCandidate candidate;
        final int score;

        ScoredLrclib(LyricCandidate candidate, int score) {
            this.candidate = candidate;
            this.score = score;
        }
    }
}
