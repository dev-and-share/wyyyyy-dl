package com.wyy.service;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.stream.Collectors;

import org.apache.commons.lang3.StringUtils;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import com.alibaba.fastjson.JSON;
import com.alibaba.fastjson.JSONArray;
import com.alibaba.fastjson.JSONObject;
import com.google.common.collect.Lists;
import com.wyy.enums.CommonRespInfo;
import com.wyy.exceptions.ServiceException;
import com.wyy.models.dtos.AlbumAnalysisRespDTO;
import com.wyy.models.dtos.AlbumDTO;
import com.wyy.models.dtos.AlbumInfoDTO;
import com.wyy.models.dtos.ArtistAnalysisRespDTO;
import com.wyy.models.dtos.ArtistDTO;
import com.wyy.models.dtos.ArtistInfoDTO;
import com.wyy.models.dtos.PlaylistAnalysisRespDTO;
import com.wyy.models.dtos.PlaylistDTO;
import com.wyy.models.dtos.PlaylistInfoDTO;
import com.wyy.models.dtos.SingleMusicAnalysisRespDTO;
import com.wyy.models.dtos.TrackDTO;
import com.wyy.models.dtos.UserPlaylistListRespDTO;
import com.wyy.models.dtos.UserPlaylistSummaryDTO;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import com.google.common.util.concurrent.ThreadFactoryBuilder;

import lombok.extern.slf4j.Slf4j;

@Service
@Slf4j
public class AnalysisService {
	
	@Autowired
    private NeteaseAPIService neteaseAPIService;

	@Autowired(required = false)
    private OnlineLyricFallbackService onlineLyricFallbackService;

    // 克制拟真型异步线程池 (核心 4, 最大 8, 队列 256): 契合真实客户端并发行为, 杜绝风控风险
    private static final ExecutorService asyncExecutor = new ThreadPoolExecutor(
            4, 8, 60L, TimeUnit.SECONDS,
            new LinkedBlockingQueue<>(256),
            new ThreadFactoryBuilder().setNameFormat("analysis-async-pool-%d").setDaemon(true).build(),
            new ThreadPoolExecutor.CallerRunsPolicy()
    );
	
	public void refreshCookie(String c) {
		neteaseAPIService.refreshCookie(c);
	}

	public SingleMusicAnalysisRespDTO analyzeSingleSong(Long id, String level) {
		return analyzeSingleSong(id, level, true);
	}

	public SingleMusicAnalysisRespDTO analyzeSingleSong(Long id, String level, boolean allowOnlineLyricFallback) {
		checkReady();
        try {
            // 🚀 P1 优化：使用 CompletableFuture 并行拉取 urlV1、songDetail、getLyric (耗时由累加转为 Max)
            CompletableFuture<String> urlFuture = CompletableFuture.supplyAsync(() -> {
                try {
                    return neteaseAPIService.urlV1(id, level);
                } catch (Exception e) {
                    log.error("拉取歌曲播放 URL 异常, songId={}", id, e);
                    return null;
                }
            }, asyncExecutor);

            CompletableFuture<String> nameFuture = CompletableFuture.supplyAsync(() -> {
                try {
                    return neteaseAPIService.songDetail(Lists.newArrayList(id));
                } catch (Exception e) {
                    log.error("拉取歌曲详情异常, songId={}", id, e);
                    return null;
                }
            }, asyncExecutor);

            CompletableFuture<String> lyricFuture = CompletableFuture.supplyAsync(() -> {
                try {
                    return neteaseAPIService.getLyric(id);
                } catch (Exception e) {
                    log.error("拉取歌词异常, songId={}", id, e);
                    return null;
                }
            }, asyncExecutor);

            CompletableFuture.allOf(urlFuture, nameFuture, lyricFuture).join();

            String urlJsonStr = urlFuture.get();
            String nameJsonStr = nameFuture.get();
            String lyricJsonStr = lyricFuture.get();

            JSONObject urlJson = StringUtils.isNotBlank(urlJsonStr) ? JSON.parseObject(urlJsonStr) : null;
            JSONObject nameJson = StringUtils.isNotBlank(nameJsonStr) ? JSON.parseObject(nameJsonStr) : null;
            JSONObject lyricJson = StringUtils.isNotBlank(lyricJsonStr) ? JSON.parseObject(lyricJsonStr) : null;

            JSONArray dataArray = urlJson != null ? urlJson.getJSONArray("data") : null;
            JSONObject songUrlData = (dataArray != null && !dataArray.isEmpty()) ? dataArray.getJSONObject(0) : null;
            
            JSONArray songsArray = nameJson != null ? nameJson.getJSONArray("songs") : null;
            if (songsArray == null || songsArray.isEmpty()) {
                return null;
            }
            JSONObject songInfo = songsArray.getJSONObject(0);

            SingleMusicAnalysisRespDTO dto = new SingleMusicAnalysisRespDTO();
            dto.setName(songInfo.getString("name"));
            dto.setRawData(songInfo); // Attach full NetEase raw song object

            // Extract Album (Check al -> album -> pc.alb)
            JSONObject alObj = songInfo.getJSONObject("al");
            if (alObj == null) {
                alObj = songInfo.getJSONObject("album");
            }
            if (alObj != null) {
                dto.setPic(alObj.getString("picUrl"));
                dto.setAl_name(alObj.getString("name"));
                dto.setAl_id(alObj.getLong("id"));
            }
            if ((dto.getAl_name() == null || dto.getAl_name().isEmpty()) && songInfo.containsKey("pc")) {
                JSONObject pcObj = songInfo.getJSONObject("pc");
                if (pcObj != null && StringUtils.isNotBlank(pcObj.getString("alb"))) {
                    dto.setAl_name(pcObj.getString("alb"));
                }
            }

            // Extract Artists (Check pc.ar first as it contains full chorus names, then ar/artists -> alias)
            String fullArtistName = null;
            if (songInfo.containsKey("pc")) {
                JSONObject pcObj = songInfo.getJSONObject("pc");
                if (pcObj != null && StringUtils.isNotBlank(pcObj.getString("ar"))) {
                    // 🛡️ 对 pc.ar 做去重清洗：网易云私人云盘字段有时会返回 "林俊杰;林俊杰" 这样的重复歌手名
                    String rawPcAr = pcObj.getString("ar").trim();
                    String deduped = java.util.Arrays.stream(rawPcAr.split("[;；/]"))
                            .map(String::trim)
                            .filter(StringUtils::isNotBlank)
                            .distinct()
                            .collect(Collectors.joining("/"));
                    fullArtistName = StringUtils.isNotBlank(deduped) ? deduped : rawPcAr;
                }
            }

            if (StringUtils.isNotBlank(fullArtistName)) {
                dto.setAr_name(fullArtistName);
            } else {
                JSONArray arArray = songInfo.getJSONArray("ar");
                if (arArray == null) {
                    arArray = songInfo.getJSONArray("artists");
                }
                if (arArray != null) {
                    String parsedAr = arArray.stream()
                            .map(ar -> {
                                JSONObject arObj = (JSONObject) ar;
                                String name = arObj.getString("name");
                                if (StringUtils.isBlank(name) && arObj.containsKey("alias")) {
                                    JSONArray alias = arObj.getJSONArray("alias");
                                    if (alias != null && !alias.isEmpty()) {
                                        name = alias.getString(0);
                                    }
                                }
                                return name;
                            })
                            .filter(StringUtils::isNotBlank)
                            .collect(Collectors.joining("/"));
                    dto.setAr_name(parsedAr);
                }
            }
            String rawLyric = lyricJson != null && lyricJson.getJSONObject("lrc") != null ? lyricJson.getJSONObject("lrc").getString("lyric") : "";
            String sanitizedLyric = com.wyy.utils.LyricUtils.sanitizeLyric(rawLyric);
            String lyricSource = !sanitizedLyric.isEmpty() ? "netease" : null;
            String tlyric = lyricJson != null && lyricJson.containsKey("tlyric") && lyricJson.getJSONObject("tlyric") != null ? lyricJson.getJSONObject("tlyric").getString("lyric") : null;
            if (sanitizedLyric.isEmpty() && allowOnlineLyricFallback && onlineLyricFallbackService != null) {
                long durationMs = songInfo.getLongValue("dt");
                OnlineLyricFallbackService.LyricResult fallback = onlineLyricFallbackService.findFallbackLyric(
                        id, dto.getName(), dto.getAr_name(), durationMs);
                if (fallback != null && !com.wyy.utils.LyricUtils.isPlaceholderOrEmpty(fallback.getLyric())) {
                    sanitizedLyric = fallback.getLyric();
                    lyricSource = fallback.getSource();
                    if (StringUtils.isBlank(tlyric) && StringUtils.isNotBlank(fallback.getTlyric())) {
                        tlyric = fallback.getTlyric();
                    }
                }
            }
            dto.setLyric(sanitizedLyric);
            dto.setLyricSource(lyricSource);
            dto.setTlyric(tlyric);
            dto.setId(id);

            if (songUrlData != null && songUrlData.getString("url") != null) {
                dto.setUrl(songUrlData.getString("url").replace("http://", "https://"));
                dto.setSize(formatSize(songUrlData.getLongValue("size")));
                dto.setType(songUrlData.getString("type"));
                if (songUrlData.containsKey("br")) {
                    dto.setBr(songUrlData.getInteger("br"));
                }
                if (songUrlData.containsKey("level")) {
                    dto.setLevel(songUrlData.getString("level"));
                } else {
                    dto.setLevel(level);
                }
                dto.setStatus(200);

                // 🎵 检查是否为试听片段 (Check if track is a free trial preview)
                if (songUrlData.containsKey("freeTrialInfo") && songUrlData.get("freeTrialInfo") != null) {
                    dto.setFreeTrial(true);
                    JSONObject fti = songUrlData.getJSONObject("freeTrialInfo");
                    if (fti != null && fti.containsKey("end") && fti.containsKey("start")) {
                        int duration = fti.getIntValue("end") - fti.getIntValue("start");
                        dto.setFreeTrialDuration(duration > 0 ? duration : null);
                    }
                } else if (songUrlData.containsKey("freeTimeTrialPrivilege") && songUrlData.getJSONObject("freeTimeTrialPrivilege") != null && songUrlData.getJSONObject("freeTimeTrialPrivilege").getIntValue("type") != 0) {
                    dto.setFreeTrial(true);
                } else {
                    dto.setFreeTrial(false);
                }
            } else {
                dto.setUrl(null);
                dto.setStatus(404);
                String reason = "因版权保护或所在地区限制暂时无法播放";
                if (songUrlData != null) {
                    int code = songUrlData.getIntValue("code");
                    int fee = songUrlData.getIntValue("fee");
                    JSONObject ftp = songUrlData.getJSONObject("freeTrialPrivilege");
                    if (ftp != null && ftp.getIntValue("cannotListenReason") == 1) {
                        reason = "因版权保护或所在地区限制暂时无法播放";
                    } else if (code == 404) {
                        reason = "因版权保护或所在地区限制暂时无法播放";
                    } else if (fee == 1 || fee == 4) {
                        reason = "VIP 或付费专享曲目，暂无播放权限";
                    } else if (StringUtils.isNotBlank(songUrlData.getString("message"))) {
                        reason = songUrlData.getString("message");
                    }
                }
                dto.setUnplayableReason(reason);
                dto.setFreeTrial(false);
            }

            return dto;
        } catch (Exception e) {
            e.printStackTrace();
            return null;
        }
    }
	
    private String parseArtists(JSONArray arArray) {
        if (arArray == null || arArray.isEmpty()) {
            return null;
        }
        String artists = arArray.stream()
            .map(ar -> {
                if (ar instanceof JSONObject) {
                    JSONObject obj = (JSONObject) ar;
                    String name = obj.getString("name");
                    if (StringUtils.isBlank(name) || "null".equalsIgnoreCase(name.trim())) {
                        JSONArray alias = obj.getJSONArray("alias");
                        if (alias != null && !alias.isEmpty()) {
                            name = alias.getString(0);
                        }
                    }
                    return name;
                } else if (ar instanceof String) {
                    return (String) ar;
                }
                return null;
            })
            .filter(name -> name != null && !name.trim().isEmpty() && !"null".equalsIgnoreCase(name.trim()) && !"undefined".equalsIgnoreCase(name.trim()))
            .collect(Collectors.joining("/"));
        return (artists != null && !artists.trim().isEmpty()) ? artists.trim() : null;
    }

    /**
     * 🎵 多源智能解析曲目歌手信息（兼容网易云云盘私有对象 pc.ar / privateCloud.artist / alias 兜底）
     */
    private String parseTrackArtists(JSONObject track) {
        if (track == null) return null;
        // 1. 标准 ar / artists 数组
        String artists = parseArtists(track.getJSONArray("ar"));
        if (StringUtils.isNotBlank(artists) && !"未知歌手".equals(artists)) {
            return artists.trim();
        }
        artists = parseArtists(track.getJSONArray("artists"));
        if (StringUtils.isNotBlank(artists) && !"未知歌手".equals(artists)) {
            return artists.trim();
        }
        // 2. 网易云私人云盘 pc 对象
        JSONObject pc = track.getJSONObject("pc");
        if (pc != null) {
            String pcAr = pc.getString("ar");
            if (StringUtils.isNotBlank(pcAr) && !"null".equalsIgnoreCase(pcAr.trim())) {
                String deduped = java.util.Arrays.stream(pcAr.split("[;；/]"))
                        .map(String::trim)
                        .filter(StringUtils::isNotBlank)
                        .distinct()
                        .collect(Collectors.joining("/"));
                return StringUtils.isNotBlank(deduped) ? deduped : pcAr.trim();
            }
            JSONObject privateCloud = pc.getJSONObject("privateCloud");
            if (privateCloud != null) {
                String cloudArtist = privateCloud.getString("artist");
                if (StringUtils.isNotBlank(cloudArtist) && !"null".equalsIgnoreCase(cloudArtist.trim())) {
                    return cloudArtist.trim();
                }
            }
        }
        // 3. 单值 artist / ar_name
        String single = track.getString("artist");
        if (StringUtils.isBlank(single)) single = track.getString("ar_name");
        if (StringUtils.isNotBlank(single) && !"null".equalsIgnoreCase(single.trim())) {
            return single.trim();
        }
        return null;
    }

    /**
     * 💿 多源智能解析专辑名称（兼容 al / album / pc.alb / privateCloud.album）
     */
    private String parseTrackAlbum(JSONObject track) {
        if (track == null) return null;
        JSONObject al = track.getJSONObject("al");
        if (al != null && StringUtils.isNotBlank(al.getString("name"))) {
            return al.getString("name").trim();
        }
        JSONObject album = track.getJSONObject("album");
        if (album != null && StringUtils.isNotBlank(album.getString("name"))) {
            return album.getString("name").trim();
        }
        JSONObject pc = track.getJSONObject("pc");
        if (pc != null) {
            String alb = pc.getString("alb");
            if (StringUtils.isNotBlank(alb)) return alb.trim();
            JSONObject privateCloud = pc.getJSONObject("privateCloud");
            if (privateCloud != null && StringUtils.isNotBlank(privateCloud.getString("album"))) {
                return privateCloud.getString("album").trim();
            }
        }
        return null;
    }

    public List<?> searchMusic(String keywords, int limit, int offset, int type) {
    	checkReady();
        try {
            String respStr = neteaseAPIService.searchMusic(keywords, limit,offset,type);
            JSONObject resp = JSON.parseObject(respStr);
            if (1 == type) {
            	//单曲	1
            	JSONArray songs = resp.getJSONObject("result").getJSONArray("songs");

                List<TrackDTO> trackList = new ArrayList<>();
                for (int i = 0; i < songs.size(); i++) {
                    JSONObject song = songs.getJSONObject(i);
                    TrackDTO dto = new TrackDTO();
                    dto.setId(song.getLong("id"));
                    dto.setName(song.getString("name"));
                    if (song.getJSONObject("al") != null) {
                        dto.setPicUrl(song.getJSONObject("al").getString("picUrl"));
                    }
                    dto.setAlbum(parseTrackAlbum(song));
                    dto.setArtists(parseTrackArtists(song));
                    trackList.add(dto);
                }
                return trackList;
            }
            
            if (100 == type) {
            	//歌手	100
            	JSONArray artists = resp.getJSONObject("result").getJSONArray("artists");
            	List<ArtistDTO> artistList = new ArrayList<>();
                for (int i = 0; i < artists.size(); i++) {
                    JSONObject artist = artists.getJSONObject(i);
                    ArtistDTO dto = new ArtistDTO();
                    dto.setId(artist.getLong("id"));
                    dto.setName(artist.getString("name"));
                    dto.setPicUrl(artist.getString("picUrl"));
                    artistList.add(dto);
                }
                return artistList;
            }
            
            if (10 == type) {
            	//专辑	10
            	JSONArray albums = resp.getJSONObject("result").getJSONArray("albums");
            	List<AlbumDTO> alubmList = new ArrayList<>();
            	for (int i = 0; i < albums.size(); i++) {
                    JSONObject alubm = albums.getJSONObject(i);
                    AlbumDTO dto =  JSON.parseObject(JSON.toJSONString(alubm),AlbumDTO.class);
                    alubmList.add(dto);
                }
                return alubmList;
            }
            
            if (1000 == type) {
            	//歌单 1000
            	JSONArray playlists = resp.getJSONObject("result").getJSONArray("playlists");
            	List<PlaylistDTO> playList = new ArrayList<>();
            	for (int i = 0; i < playlists.size(); i++) {
                    JSONObject p = playlists.getJSONObject(i);
                    PlaylistDTO dto =  JSON.parseObject(JSON.toJSONString(p),PlaylistDTO.class);
                    playList.add(dto);
                }
            	return playList;
            }
            return null;
        } catch (Exception e) {
            return Collections.emptyList();
        }
    }

    public PlaylistAnalysisRespDTO analyzePlaylist(Long playlistId) {
    	checkReady();
        PlaylistAnalysisRespDTO result = new PlaylistAnalysisRespDTO();
        try {
            String jsonStr = neteaseAPIService.getPlaylistDetail(playlistId);
            JSONObject json = JSON.parseObject(jsonStr);
            JSONObject playlist = json.getJSONObject("playlist");

            PlaylistInfoDTO playlistInfo = new PlaylistInfoDTO();
            playlistInfo.setId(playlist.getLong("id"));
            playlistInfo.setName(playlist.getString("name"));
            playlistInfo.setCoverImgUrl(playlist.getString("coverImgUrl"));
            playlistInfo.setDescription(playlist.getString("description"));
            if (playlist.getJSONObject("creator") != null) {
                playlistInfo.setCreator(playlist.getJSONObject("creator").getString("nickname"));
            } else {
                playlistInfo.setCreator(playlist.getString("creator"));
            }
            int rawTrackCount = playlist.getIntValue("trackCount") + playlist.getIntValue("cloudTrackCount");
            playlistInfo.setTrackCount(rawTrackCount);

            Long creatorUserId = playlist.getLong("userId");
            if (creatorUserId == null && playlist.getJSONObject("creator") != null) {
                creatorUserId = playlist.getJSONObject("creator").getLong("userId");
            }
            Boolean isSubscribed = playlist.getBoolean("subscribed");
            Long currentUid = neteaseAPIService.getUid();
            boolean isCreator = (currentUid != null && creatorUserId != null && currentUid.equals(creatorUserId));

            // 如果官方接口返回 false 但不是创建者，且当前用户已登录，则辅助校验用户歌单库
            if ((isSubscribed == null || !isSubscribed) && !isCreator && currentUid != null) {
                try {
                    isSubscribed = isUserSubscribedToPlaylist(currentUid, playlistId);
                } catch (Exception ignored) {
                }
            }

            playlistInfo.setUserId(creatorUserId);
            playlistInfo.setSubscribed(isSubscribed != null ? isSubscribed : false);
            playlistInfo.setIsCreator(isCreator);

            JSONArray tracks = playlist.getJSONArray("tracks");
            List<TrackDTO> trackList = new ArrayList<>();
            if (tracks != null) {
                for (int i = 0; i < tracks.size(); i++) {
                    JSONObject track = tracks.getJSONObject(i);
                    TrackDTO dto = new TrackDTO();
                    dto.setId(track.getLong("id"));
                    dto.setName(track.getString("name"));
                    if (track.getJSONObject("al") != null) {
                        dto.setPicUrl(track.getJSONObject("al").getString("picUrl"));
                    }
                    dto.setAlbum(parseTrackAlbum(track));
                    dto.setArtists(parseTrackArtists(track));
                    trackList.add(dto);
                }
            }

            // 🚀 突破 1000 首限制：若 trackIds 总数大于 tracks (1000)，自动批量请求 /song/detail 补齐剩余全部歌曲！
            JSONArray trackIds = playlist.getJSONArray("trackIds");
            if (trackIds != null && trackIds.size() > trackList.size()) {
                log.info("歌单总数超出 1000 首 (trackCount={}, trackIds={}), 正在批量补充后续歌曲详情...", playlistInfo.getTrackCount(), trackIds.size());
                List<Long> remainingIds = new ArrayList<>();
                for (int i = trackList.size(); i < trackIds.size(); i++) {
                    JSONObject item = trackIds.getJSONObject(i);
                    if (item != null && item.containsKey("id")) {
                        remainingIds.add(item.getLong("id"));
                    }
                }
                
                // 每次 500 首批量获取歌曲详情 (使用 CompletableFuture 并发并行拉取，大幅缩短大歌单等待耗时)
                List<List<Long>> chunks = Lists.partition(remainingIds, 500);
                List<CompletableFuture<List<TrackDTO>>> chunkFutures = chunks.stream()
                    .map(chunk -> CompletableFuture.supplyAsync(() -> {
                        List<TrackDTO> chunkTracks = new ArrayList<>();
                        try {
                            String detailJsonStr = neteaseAPIService.songDetail(chunk);
                            JSONObject detailJson = JSON.parseObject(detailJsonStr);
                            JSONArray songs = detailJson != null ? detailJson.getJSONArray("songs") : null;
                            if (songs != null) {
                                for (int i = 0; i < songs.size(); i++) {
                                    JSONObject song = songs.getJSONObject(i);
                                    TrackDTO dto = new TrackDTO();
                                    dto.setId(song.getLong("id"));
                                    dto.setName(song.getString("name"));
                                    if (song.getJSONObject("al") != null) {
                                        dto.setPicUrl(song.getJSONObject("al").getString("picUrl"));
                                    }
                                    dto.setAlbum(parseTrackAlbum(song));
                                    dto.setArtists(parseTrackArtists(song));
                                    chunkTracks.add(dto);
                                }
                            }
                        } catch (Exception ex) {
                            log.error("批量补全歌单剩余歌曲详情失败, size={}", chunk.size(), ex);
                        }
                        return chunkTracks;
                    }, asyncExecutor))
                    .collect(Collectors.toList());

                CompletableFuture.allOf(chunkFutures.toArray(new CompletableFuture[0])).join();

                for (CompletableFuture<List<TrackDTO>> cf : chunkFutures) {
                    try {
                        trackList.addAll(cf.get());
                    } catch (Exception ignore) {
                    }
                }
                log.info("歌单详情全量解析完毕, 实际获得歌曲数: {}", trackList.size());
            }

            if (playlistInfo.getTrackCount() == null || playlistInfo.getTrackCount() == 0) {
                playlistInfo.setTrackCount(trackList.size());
            } else {
                playlistInfo.setTrackCount(Math.max(playlistInfo.getTrackCount(), trackList.size()));
            }

            playlistInfo.setTracks(trackList);
            result.setPlaylist(playlistInfo);
            result.setStatus(200);
        } catch (Exception e) {
            log.error("解析歌单失败, id={}", playlistId, e);
            result.setStatus(500);
        }
        return result;
    }

    public AlbumAnalysisRespDTO analyzeAlbum(Long albumId) {
    	checkReady();
        AlbumAnalysisRespDTO result = new AlbumAnalysisRespDTO();
        try {
            String jsonStr = neteaseAPIService.getAlbumDetail(albumId);
            JSONObject json = JSON.parseObject(jsonStr);
            JSONObject album = json.getJSONObject("album");

            AlbumInfoDTO albumInfo = new AlbumInfoDTO();
            albumInfo.setId(album.getLong("id"));
            albumInfo.setName(album.getString("name"));
            albumInfo.setCoverImgUrl(album.getString("picUrl"));
            albumInfo.setPublishTime(album.getLong("publishTime"));
            albumInfo.setArtist(album.getJSONObject("artist") != null ? album.getJSONObject("artist").getString("name") : null);

            JSONArray songs = json.getJSONArray("songs");
            List<TrackDTO> trackList = new ArrayList<>();
            if (songs != null) {
                for (int i = 0; i < songs.size(); i++) {
                    JSONObject track = songs.getJSONObject(i);
                    TrackDTO dto = new TrackDTO();
                    dto.setId(track.getLong("id"));
                    dto.setName(track.getString("name"));
                    if (track.getJSONObject("al") != null) {
                        dto.setPicUrl(track.getJSONObject("al").getString("picUrl"));
                        dto.setAlbum(track.getJSONObject("al").getString("name"));
                    }
                    dto.setArtists(parseArtists(track.getJSONArray("ar")));
                    trackList.add(dto);
                }
            }
            albumInfo.setSongs(trackList);
            result.setAlbum(albumInfo);
            result.setStatus(200);
        } catch (Exception e) {
            result.setStatus(500);
        }
        return result;
    }

    public ArtistAnalysisRespDTO analyzeArtist(Long artistId) {
        checkReady();
        ArtistAnalysisRespDTO result = new ArtistAnalysisRespDTO();
        try {
            String jsonStr = neteaseAPIService.getArtistDetail(artistId);
            JSONObject json = JSON.parseObject(jsonStr);
            JSONObject artist = json.getJSONObject("artist");

            ArtistInfoDTO artistInfo = new ArtistInfoDTO();
            if (artist != null) {
                artistInfo.setId(artist.getLong("id"));
                artistInfo.setName(artist.getString("name"));
                artistInfo.setCoverImgUrl(artist.getString("picUrl"));
                artistInfo.setBriefDesc(artist.getString("briefDesc"));
                artistInfo.setMusicSize(artist.getInteger("musicSize"));
                artistInfo.setAlbumSize(artist.getInteger("albumSize"));
            }

            JSONArray hotSongs = json.getJSONArray("hotSongs");
            List<TrackDTO> trackList = new ArrayList<>();
            if (hotSongs != null) {
                for (int i = 0; i < hotSongs.size(); i++) {
                    JSONObject track = hotSongs.getJSONObject(i);
                    TrackDTO dto = new TrackDTO();
                    dto.setId(track.getLong("id"));
                    dto.setName(track.getString("name"));
                    if (track.containsKey("al") && track.getJSONObject("al") != null) {
                        dto.setPicUrl(track.getJSONObject("al").getString("picUrl"));
                    }
                    dto.setAlbum(parseTrackAlbum(track));
                    dto.setArtists(parseTrackArtists(track));
                    trackList.add(dto);
                }
            }
            artistInfo.setSongs(trackList);
            result.setArtist(artistInfo);
            result.setStatus(200);
        } catch (Exception e) {
            log.error("解析歌手热门歌曲失败, id={}", artistId, e);
            result.setStatus(500);
        }
        return result;
    }
    
    public UserPlaylistListRespDTO getUserPlaylists( int limit, int offset) {
    	checkReady();
        UserPlaylistListRespDTO resp = new UserPlaylistListRespDTO();
        List<UserPlaylistSummaryDTO> allPlaylists = new ArrayList<>();
        boolean hasMore = true;
        int currentOffset = offset;
        Long userUid = neteaseAPIService.getUserUid();
        if (userUid == null) {
            try {
                userUid = neteaseAPIService.getAccountInfo();
            } catch (Exception ignored) {
            }
        }
        try {
            while (hasMore) {
                String jsonStr = neteaseAPIService.getUserPlaylist(userUid, limit, currentOffset);
                JSONObject root = JSON.parseObject(jsonStr);

                JSONArray playlistArray = root.getJSONArray("playlist");
                hasMore = root.getBooleanValue("more") && (playlistArray != null && !playlistArray.isEmpty());

                if (playlistArray != null) {
                    for (int i = 0; i < playlistArray.size(); i++) {
                        JSONObject pl = playlistArray.getJSONObject(i);
                        UserPlaylistSummaryDTO dto = new UserPlaylistSummaryDTO();
                        dto.setId(pl.getLong("id"));
                        dto.setName(pl.getString("name"));
                        dto.setCoverImgUrl(pl.getString("coverImgUrl"));

                        JSONObject creator = pl.getJSONObject("creator");
                        dto.setCreator(creator != null ? creator.getString("nickname") : null);

                        int totalTrackCount = pl.getIntValue("trackCount") + pl.getIntValue("cloudTrackCount");
                        dto.setTrackCount(totalTrackCount);
                        dto.setDescription(pl.getString("description"));
                        dto.setSubscribed(pl.getBoolean("subscribed"));
                        if (creator != null) {
                            dto.setUserId(creator.getLong("userId"));
                        } else {
                            dto.setUserId(pl.getLong("userId"));
                        }
                        allPlaylists.add(dto);
                    }
                }

                currentOffset += limit; // 下一页偏移
            }

            resp.setPlaylists(allPlaylists);
            resp.setTotal(allPlaylists.size());
            resp.setStatus(200);
        } catch (Exception e) {
            log.error("获取用户歌单列表失败, userUid={}", userUid, e);
            resp.setPlaylists(Collections.emptyList());
            resp.setTotal(0);
            resp.setStatus(500);
        }
        return resp;
    }

    public static String formatSize(long value) {
        String[] units = {"B", "KB", "MB", "GB", "TB"};
        double size = value;
        for (String unit : units) {
            if (size < 1024) {
                return String.format("%.2f%s", size, unit);
            }
            size /= 1024.0;
        }
        return String.format("%.2fPB", size);
    }

    /**
     * 统一将已匹配到的本地音轨元数据覆盖到单曲分析 DTO 中 (DRY 收口)
     */
    public void applyLocalTrackOverride(SingleMusicAnalysisRespDTO songInfo, com.wyy.models.dtos.DownloadHistoryItem localItem) {
        if (songInfo == null || localItem == null || !Boolean.TRUE.equals(localItem.getFileExists())) {
            return;
        }
        StringBuilder urlBuilder = new StringBuilder("/v3/stream?");
        if (localItem.getSongId() != null && localItem.getSongId() > 0) {
            urlBuilder.append("id=").append(localItem.getSongId()).append("&");
        }
        if (localItem.getId() != null && localItem.getId() > 0) {
            urlBuilder.append("historyId=").append(localItem.getId()).append("&");
        }
        String p = org.apache.commons.lang3.StringUtils.isNotBlank(localItem.getRelativePath())
                ? localItem.getRelativePath()
                : localItem.getFilePath();
        if (org.apache.commons.lang3.StringUtils.isNotBlank(p)) {
            try {
                urlBuilder.append("path=").append(java.net.URLEncoder.encode(p, java.nio.charset.StandardCharsets.UTF_8.name())).append("&");
            } catch (Exception ignored) {}
        }
        String streamUrl = urlBuilder.toString();
        if (streamUrl.endsWith("&") || streamUrl.endsWith("?")) {
            streamUrl = streamUrl.substring(0, streamUrl.length() - 1);
        }
        songInfo.setUrl(streamUrl);
        songInfo.setFreeTrial(false);
        songInfo.setFreeTrialDuration(null);
        songInfo.setUnplayableReason(null);
        songInfo.setStatus(200);
        songInfo.setIsLocal(true);
        if (localItem.getFileSize() != null && localItem.getFileSize() > 0) {
            songInfo.setSize(formatSize(localItem.getFileSize()));
        }
        if (localItem.getQuality() != null && !localItem.getQuality().trim().isEmpty()) {
            songInfo.setType(localItem.getQuality().toUpperCase());
            songInfo.setLevel(localItem.getQuality().toLowerCase());
            String q = localItem.getQuality().toLowerCase();
            if (q.contains("hires") || q.contains("hr")) {
                songInfo.setBr(1920000);
            } else if (q.contains("lossless") || q.contains("flac")) {
                songInfo.setBr(999000);
            } else if (q.contains("exhigh") || q.contains("320")) {
                songInfo.setBr(320000);
            } else if (q.contains("standard") || q.contains("128")) {
                songInfo.setBr(128000);
            }
        }

        // 🚀 若云端曲目歌手/专辑缺失或为未知歌手，从本地已核验的元数据中智能补齐
        if ((songInfo.getAr_name() == null || songInfo.getAr_name().trim().isEmpty() || "未知歌手".equals(songInfo.getAr_name().trim()))
                && localItem.getArtist() != null && !localItem.getArtist().trim().isEmpty() && !"未知歌手".equals(localItem.getArtist().trim())) {
            songInfo.setAr_name(localItem.getArtist().trim());
        }
        if ((songInfo.getAl_name() == null || songInfo.getAl_name().trim().isEmpty())
                && localItem.getAlbum() != null && !localItem.getAlbum().trim().isEmpty() && !"外部导入曲库".equals(localItem.getAlbum().trim())) {
            songInfo.setAl_name(localItem.getAlbum().trim());
        }
        if ((songInfo.getName() == null || songInfo.getName().trim().isEmpty())
                && localItem.getSongName() != null && !localItem.getSongName().trim().isEmpty()) {
            songInfo.setName(localItem.getSongName().trim());
        }
    }
    
    /**
     * 辅助校验指定歌单是否在当前登录用户的收藏列表中
     */
    private boolean isUserSubscribedToPlaylist(Long uid, Long playlistId) {
        if (uid == null || playlistId == null) return false;
        try {
            String jsonStr = neteaseAPIService.getUserPlaylist(uid, 500, 0);
            JSONObject root = JSON.parseObject(jsonStr);
            JSONArray playlistArray = root.getJSONArray("playlist");
            if (playlistArray != null) {
                for (int i = 0; i < playlistArray.size(); i++) {
                    JSONObject pl = playlistArray.getJSONObject(i);
                    if (playlistId.equals(pl.getLong("id"))) {
                        Boolean sub = pl.getBoolean("subscribed");
                        return Boolean.TRUE.equals(sub);
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private void checkReady() {
    	if (!neteaseAPIService.checkReady()) {
    		throw new ServiceException(CommonRespInfo.NO_COOKIE_ERROR);
    	}
    }

    /**
     * 获取用户专属每日推荐歌曲列表
     */
    public List<TrackDTO> getDailyRecommendSongs() {
        checkReady();
        try {
            String jsonStr = neteaseAPIService.getDailyRecommendSongs();
            JSONObject json = JSON.parseObject(jsonStr);
            if (json == null) {
                return Collections.emptyList();
            }
            int code = json.getIntValue("code");
            if (code != 200) {
                String msg = json.getString("message") != null ? json.getString("message") : json.getString("msg");
                log.warn("获取每日推荐失败: code={}, msg={}", code, msg);
                throw new ServiceException(String.valueOf(code), msg != null ? msg : "获取每日推荐失败，请检查 Cookie 登录状态");
            }
            JSONObject dataObj = json.getJSONObject("data");
            JSONArray dailySongs = dataObj != null ? dataObj.getJSONArray("dailySongs") : json.getJSONArray("recommend");
            if (dailySongs == null) {
                return Collections.emptyList();
            }
            List<TrackDTO> trackList = new ArrayList<>();
            for (int i = 0; i < dailySongs.size(); i++) {
                JSONObject song = dailySongs.getJSONObject(i);
                TrackDTO dto = new TrackDTO();
                dto.setId(song.getLong("id"));
                dto.setName(song.getString("name"));
                if (song.getJSONObject("al") != null) {
                    dto.setPicUrl(song.getJSONObject("al").getString("picUrl"));
                }
                dto.setAlbum(parseTrackAlbum(song));
                dto.setArtists(parseTrackArtists(song));
                String reason = song.getString("reason");
                if (reason == null || reason.trim().isEmpty()) {
                    Object recReasonObj = song.get("recommendReason");
                    if (recReasonObj instanceof String) {
                        reason = (String) recReasonObj;
                    } else if (recReasonObj instanceof JSONObject) {
                        reason = ((JSONObject) recReasonObj).getString("reason");
                    }
                }
                dto.setReason(reason);
                trackList.add(dto);
            }
            return trackList;
        } catch (ServiceException se) {
            throw se;
        } catch (Exception e) {
            log.error("获取每日推荐异常", e);
            throw new ServiceException(CommonRespInfo.SERVICE_EXECUTION_ERROR, e);
        }
    }

    /**
     * 听歌打卡 (向网易云官方上报播放完成事件)
     * @param songId 网易云正整数数字 ID
     * @param sourceId 来源歌单/专辑 ID
     * @param time 播放时长(秒)
     * @return 是否打卡成功
     */
    public boolean scrobbleTrack(Long songId, Long sourceId, Integer time) {
        if (songId == null || songId <= 0) {
            log.warn("⚠️ [Scrobble] songId 无效或非网易云曲目，跳过打卡: songId={}", songId);
            return false;
        }
        try {
            checkReady();
            String respStr = neteaseAPIService.scrobbleTrack(songId, sourceId, time);
            JSONObject json = JSON.parseObject(respStr);
            boolean success = json != null && json.getIntValue("code") == 200;
            if (!success) {
                log.warn("⚠️ [Scrobble] 网易云打卡响应非 200: resp={}", respStr);
            }
            return success;
        } catch (Exception e) {
            log.warn("⚠️ [Scrobble] 听歌打卡未完成 (账号未就绪或接口响应异常): songId={}, error={}", songId, e.getMessage());
            return false;
        }
    }
	
}
