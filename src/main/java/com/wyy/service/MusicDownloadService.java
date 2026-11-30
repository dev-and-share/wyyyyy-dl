package com.wyy.service;

import java.io.IOException;
import java.io.UnsupportedEncodingException;
import java.nio.file.Paths;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.Collection;
import java.util.concurrent.ConcurrentHashMap;
import com.wyy.models.common.DownloadTaskStatus;
import java.util.stream.Collectors;

import jakarta.annotation.Resource;

import org.apache.commons.lang3.StringUtils;
import org.springframework.beans.factory.InitializingBean;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import com.alibaba.fastjson.JSON;
import com.wyy.enums.CommonRespInfo;
import com.wyy.exceptions.ServiceException;
import com.wyy.models.dtos.AlbumAnalysisRespDTO;
import com.wyy.models.dtos.PlaylistAnalysisRespDTO;
import com.wyy.models.dtos.SingleMusicAnalysisRespDTO;
import com.wyy.models.dtos.TrackDTO;
import com.wyy.utils.FileUtils;
import com.wyy.utils.HttpClientUtil;
import com.wyy.utils.TagUtils;
import com.wyy.dao.IHistoryStorageRepository;

import java.io.BufferedWriter;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FileWriter;

import lombok.extern.slf4j.Slf4j;

@Service
@Slf4j
public class MusicDownloadService implements InitializingBean {

	public static final ThreadPoolExecutor executor = new ThreadPoolExecutor(5, 5, 60, TimeUnit.MINUTES,
			new ArrayBlockingQueue<>(10000));

	public static final ConcurrentHashMap<Long, DownloadTaskStatus> downloadTasks = new ConcurrentHashMap<>();

	@Value("${download.path}")
	private String path;

	@Value("${download.async-on-play.enabled:true}")
	private boolean asyncOnPlayEnabled = true;

	private Boolean repeat = true;

	@Override
	public void afterPropertiesSet() throws Exception {
		String repeatFilePath = path + "repeat";
		File repeatFile = new File(repeatFilePath);
		if (!repeatFile.exists()) {
			this.repeat = true;
		} else {
			try (FileInputStream fileInputStream = new FileInputStream(repeatFile)) {
				byte[] arr = new byte[1];
				fileInputStream.read(arr);
				fileInputStream.close();
				String string = new String(arr);
				log.info("读取到repeat:{}", string);
				if ("1".equals(string)) {
					this.repeat = true;
				} else {
					this.repeat = false;
				}
			} catch (IOException e) {
				log.error("读取文件错误!", e);
			}
		}

		// 📦 拔除 ids.txt：启动时一次性将历史遗留的 ids.txt 迁移入 SQLite 数据库并彻底归档
		try {
			if (downloadHistoryDAO != null) {
				downloadHistoryDAO.migrateLegacyIdsFileIfPresent(this.path);
			}
		} catch (Exception e) {
			log.warn("检查并迁移历史 ids.txt 异常", e);
		}
	}

	@Resource
	private AnalysisService analysisService;

	public String getPath() {
		return path;
	}

	public void setPath(String path) {
		this.path = path;
	}

	public static String getType(String url) {
		return getType(url, null);
	}

	public static String getType(String url, String fallbackType) {
		if (url != null && !url.trim().isEmpty()) {
			String cleanUrl = url.contains("?") ? url.substring(0, url.indexOf("?")) : url;
			int lastSlash = cleanUrl.lastIndexOf("/");
			String lastSegment = (lastSlash >= 0) ? cleanUrl.substring(lastSlash + 1) : cleanUrl;
			int dotIndex = lastSegment.lastIndexOf(".");
			if (dotIndex >= 0 && dotIndex < lastSegment.length() - 1) {
				String ext = lastSegment.substring(dotIndex).toLowerCase();
				if (ext.matches("^\\.(mp3|flac|m4a|aac|wav|ogg|ape|wma)$")) {
					return ext;
				}
			}
		}
		if (fallbackType != null && !fallbackType.trim().isEmpty()) {
			String cleanFallback = fallbackType.trim().toLowerCase();
			if (!cleanFallback.startsWith(".")) {
				cleanFallback = "." + cleanFallback;
			}
			if (cleanFallback.matches("^\\.(mp3|flac|m4a|aac|wav|ogg|ape|wma)$")) {
				return cleanFallback;
			}
		}
		return ".mp3";
	}

	@Resource
	private IHistoryStorageRepository downloadHistoryDAO;

	@Resource
	private com.wyy.service.storage.IStorageService storageService;

	public void downloadSingleSongV2(Long id) {
		downloadSingleSongV2(id, false);
	}

	public void downloadSingleSongV2(Long id, boolean force) {
		doDownloadSingleSongV2(id, this.path, "未知歌曲", force);
	}

	/**
	 * 🚀 边播边存后台静默落盘调度器（自动按歌单/专辑分类，试听曲目严格过滤）
	 */
	public void asyncDownloadOnPlay(Long id, String playlistName, String albumName, String trackName) {
		if (!asyncOnPlayEnabled || id == null || id <= 0) return;
		DownloadTaskStatus existing = downloadTasks.get(id);
		if (existing != null && ("DOWNLOADING".equals(existing.getStatus()) || "SUCCESS".equals(existing.getStatus()))) {
			return;
		}
		String targetDir = this.path + "__曲库__/";
		if (org.apache.commons.lang3.StringUtils.isNotBlank(playlistName)) {
			targetDir = this.path + "歌单/" + FileUtils.getValidatedPathName(playlistName) + "/";
		} else if (org.apache.commons.lang3.StringUtils.isNotBlank(albumName)) {
			targetDir = this.path + "专辑/" + FileUtils.getValidatedPathName(albumName) + "/";
		}
		final String finalDir = targetDir;
		final String finalName = (trackName != null && !trackName.trim().isEmpty()) ? trackName : "未知歌曲";
		executor.execute(() -> {
			try {
				doDownloadSingleSongV2(id, finalDir, finalName);
			} catch (Exception e) {
				log.warn("边播边存异步任务执行异常, id={}", id, e);
			}
		});
	}

	public void doDownloadSingleSongV2(Long id, String path, String trackName) {
		doDownloadSingleSongV2(id, path, trackName, false);
	}

	public void doDownloadSingleSongV2(Long id, String path, String trackName, boolean force) {
		DownloadTaskStatus taskStatus = downloadTasks.get(id);
		if (taskStatus == null) {
			taskStatus = new DownloadTaskStatus(id, trackName, "PENDING", null, System.currentTimeMillis(), null);
			downloadTasks.put(id, taskStatus);
		} else {
			taskStatus.setStatus("PENDING");
			taskStatus.setErrorMsg(null);
		}

		if (!force && !repeat && downloadHistoryDAO.isSongDownloaded(id)) {
			log.info("歌曲id: {} 在 SQLite 已下载数据库中已存在, 跳过重复下载!", id);
			taskStatus.setStatus("SKIP");
			taskStatus.setErrorMsg("该歌曲已存在于本地磁盘中，跳过重复下载");
			return;
		}

		taskStatus.setStatus("DOWNLOADING");
		try {
			SingleMusicAnalysisRespDTO analysisSingleMusic = analysisService.analyzeSingleSong(id, "lossless");
			if (analysisSingleMusic == null || 200 != analysisSingleMusic.getStatus()) {
				throw new RuntimeException("分析歌曲URL失败");
			}

			// 🛡️ 二次跨库查重：即使外部导入文件暂无 song_id 或歌手别名不同，只要本地/外部曲库按歌名+歌手/目录匹配成功则跳过下载
			if (!force && !repeat) {
				com.wyy.models.dtos.DownloadHistoryItem existingLocal = downloadHistoryDAO.findLocalFileBySongOrName(
						id, analysisSingleMusic.getName(), analysisSingleMusic.getAr_name());
				if (existingLocal != null && Boolean.TRUE.equals(existingLocal.getFileExists())) {
					log.info("歌曲 《{}》({}) 已存在于本地曲库 ({})，自动跳过重复下载!",
							analysisSingleMusic.getName(), analysisSingleMusic.getAr_name(), existingLocal.getFilePath());
					taskStatus.setName(analysisSingleMusic.getName());
					taskStatus.setFilePath(existingLocal.getFilePath());
					taskStatus.setStatus("SKIP");
					taskStatus.setErrorMsg("该歌曲已存在于本地磁盘中，跳过重复下载");
					return;
				}
			}

			// 🛑 核心防污染拦截：如果标记为试听，直接拒绝落盘（若人工强制落盘则放行）
			if (Boolean.TRUE.equals(analysisSingleMusic.getFreeTrial())) {
				if (!force) {
					log.info("歌曲 id: {} 为 VIP 试听片段，已阻止落盘入库", id);
					if (analysisSingleMusic.getName() != null) {
						taskStatus.setName(analysisSingleMusic.getName());
					}
					taskStatus.setStatus("SKIP");
					taskStatus.setErrorMsg("此曲为 VIP 试听片段(无法获取完整版音频)，已自动阻止落盘入库");
					return;
				} else {
					log.info("歌曲 id: {} 为 VIP 试听片段，用户人工确认允许强制落盘入库", id);
				}
			}

			taskStatus.setName(analysisSingleMusic.getName());
			String artist = analysisSingleMusic.getAr_name();
			String songName = analysisSingleMusic.getName();

			// 🗂️ 目录决策：若未指定具体歌单/专辑目录，单一已知歌手归档至 {歌手名}/，多歌手/群星/未知归档至 __曲库__/
			String dir = path;
			if (dir.equals(this.path) || dir.equals(this.path + "__曲库__/") || dir.endsWith("/__曲库__/")) {
				if (isSingleKnownArtist(artist)) {
					dir = this.path + FileUtils.getValidatedPathName(artist.trim()) + "/";
				} else {
					dir = this.path + "__曲库__/";
				}
			}

			String fileName = (org.apache.commons.lang3.StringUtils.isNotBlank(artist))
					? FileUtils.getValidatedPathName(artist + " - " + songName)
					: FileUtils.getValidatedPathName(songName);
			log.info("开始将歌曲: {} 写入目录: {}", fileName, dir);
			File file = Paths.get(dir, fileName + getType(analysisSingleMusic.getUrl(), analysisSingleMusic.getType())).toFile();
			FileUtils.writeToFile(file.toPath(),
					HttpClientUtil.getInputStream(analysisSingleMusic.getUrl(), null));

			// 🛑 核心防污染拦截：如果音频文件缺失、大小为0、或在非强制模式下小于 1.25MB (1,250,000 字节) 试听片段，统一拒绝落盘入库并清理残留
			long sz = file.exists() ? file.length() : 0L;
			if (!file.exists() || sz == 0) {
				try { if (file.exists()) file.delete(); } catch (Exception ignored) {}
				throw new RuntimeException("音频文件下载失败或内容为空(0字节)");
			}
			if (!force && sz < 1250000) {
				log.warn("检测到歌曲: {} 音频缺失或属于 30s VIP 试听片段 (大小: {} 字节)，自动擦除并拒绝入库!", fileName, sz);
				try { if (file.exists()) file.delete(); } catch (Exception ignored) {}
				File residualLrc = Paths.get(dir, fileName + ".lrc").toFile();
				try { if (residualLrc.exists()) residualLrc.delete(); } catch (Exception ignored) {}
				throw new RuntimeException("该歌曲未成功获取有效完整音频(大小: " + sz + " 字节)，已自动阻止落盘与入库");
			}

			TagUtils.setTags(file, analysisSingleMusic.getName(), analysisSingleMusic.getAr_name(),
					analysisSingleMusic.getAl_name());
			log.info("将歌曲: {} 写入目录: {} 已完成!", fileName, dir);
			String lyricContent = com.wyy.utils.LyricUtils.sanitizeLyric(analysisSingleMusic.getLyric());
			if (!lyricContent.isEmpty()) {
				try {
					log.info("开始将歌词: {} 写入目录: {}", fileName, dir);
					FileUtils.writeToFile(Paths.get(dir, fileName + ".lrc"),
							lyricContent.getBytes("UTF-8"));
					log.info("将歌词: {} 写入目录: {} 已完成!", fileName, dir);
				} catch (UnsupportedEncodingException e) {
					e.printStackTrace();
				}
			} else {
				log.info("Skip writing .lrc file for {} due to empty or placeholder lyric", fileName);
			}
			taskStatus.setStatus("SUCCESS");
			taskStatus.setFilePath(file.getAbsolutePath());

			long downloadedFileSize = file.length();
			File lrcFile = Paths.get(dir, fileName + ".lrc").toFile();
			String recordFilePath = file.getAbsolutePath();

			try {
				// 存储层统一归档：本地模式返回本地物理路径，云原生 S3 模式同步至云端并返回存储键
				String s3Key = (dir.startsWith(this.path) ? dir.substring(this.path.length()) : "") + file.getName();
				while (s3Key.startsWith("/")) s3Key = s3Key.substring(1);
				String uploadedKey = storageService.uploadFile(s3Key, file, null);
				if (uploadedKey != null) {
					recordFilePath = uploadedKey;
				}

				if (lrcFile.exists()) {
					String lrcKey = (dir.startsWith(this.path) ? dir.substring(this.path.length()) : "") + lrcFile.getName();
					while (lrcKey.startsWith("/")) lrcKey = lrcKey.substring(1);
					storageService.uploadFile(lrcKey, lrcFile, "text/plain; charset=UTF-8");
				}
			} finally {
				// 云端 S3 模式下上传完毕后立即清理 /tmp 临时文件，防止撑爆 Lambda 512MB 临时磁盘
				if (storageService != null && storageService.isCloudStorage()) {
					try { if (file.exists()) file.delete(); } catch (Exception ignored) {}
					try { if (lrcFile.exists()) lrcFile.delete(); } catch (Exception ignored) {}
				}
			}

			// 记录到历史库 (SQLite/RDS/DynamoDB) 及扩展 Raw JSON 子表
			try {
				long historyId = downloadHistoryDAO.addRecord(
						id,
						analysisSingleMusic.getName(),
						analysisSingleMusic.getAr_name(),
						analysisSingleMusic.getAl_name(),
						recordFilePath,
						downloadedFileSize,
						"lossless",
						"SUCCESS"
				);
				if (historyId > 0 && analysisSingleMusic != null) {
					String rawJson = com.alibaba.fastjson.JSON.toJSONString(analysisSingleMusic);
					downloadHistoryDAO.saveRawJson(historyId, rawJson);
					if (!lyricContent.isEmpty()) {
						String lrcSrc = org.apache.commons.lang3.StringUtils.defaultIfBlank(
								analysisSingleMusic.getLyricSource(), "netease");
						downloadHistoryDAO.updateLyricSource(historyId, lrcSrc);
					}
				}
			} catch (Exception ex) {
				log.error("写入下载历史及 Raw JSON 失败", ex);
			}
		} catch (Exception e) {
			log.error("下载歌曲失败, id: {}", id, e);
			taskStatus.setStatus("FAILED");
			taskStatus.setErrorMsg(e.getMessage() != null ? e.getMessage() : e.toString());
		}
	}

	public void downloadPlaylistV2(Long id) {
		PlaylistAnalysisRespDTO analysisPlaylist = analysisService.analyzePlaylist(id);
		if (200 != analysisPlaylist.getStatus()) {
			throw new ServiceException(CommonRespInfo.SYS_ERROR);
		}
		List<TrackDTO> tracks = analysisPlaylist.getPlaylist().getTracks();
		boolean isCloud = storageService != null && storageService.isCloudStorage();
		List<java.util.concurrent.CompletableFuture<Void>> futures = new java.util.ArrayList<>();
		for (TrackDTO trackDTO : tracks) {
			DownloadTaskStatus taskStatus = new DownloadTaskStatus(trackDTO.getId(), trackDTO.getName(), "PENDING", null, System.currentTimeMillis());
			downloadTasks.put(trackDTO.getId(), taskStatus);
			Runnable task = () -> doDownloadSingleSongV2(trackDTO.getId(), this.path + "歌单/"
					+ FileUtils.getValidatedPathName(analysisPlaylist.getPlaylist().getName()) + "/", trackDTO.getName());
			if (isCloud) {
				futures.add(java.util.concurrent.CompletableFuture.runAsync(task, executor));
			} else {
				executor.execute(task);
			}
		}
		if (isCloud && !futures.isEmpty()) {
			java.util.concurrent.CompletableFuture.allOf(futures.toArray(new java.util.concurrent.CompletableFuture[0])).join();
		}
	}

	public void downloadAlbumV2(Long id) {
		AlbumAnalysisRespDTO analysisAlbum = analysisService.analyzeAlbum(id);
		if (200 != analysisAlbum.getStatus()) {
			throw new ServiceException(CommonRespInfo.SYS_ERROR);
		}
		List<TrackDTO> tracks = analysisAlbum.getAlbum().getSongs();
		boolean isCloud = storageService != null && storageService.isCloudStorage();
		List<java.util.concurrent.CompletableFuture<Void>> futures = new java.util.ArrayList<>();
		for (TrackDTO trackDTO : tracks) {
			DownloadTaskStatus taskStatus = new DownloadTaskStatus(trackDTO.getId(), trackDTO.getName(), "PENDING", null, System.currentTimeMillis());
			downloadTasks.put(trackDTO.getId(), taskStatus);
			Runnable task = () -> doDownloadSingleSongV2(trackDTO.getId(),
					this.path + "专辑/" + FileUtils.getValidatedPathName(analysisAlbum.getAlbum().getName()) + "/", trackDTO.getName());
			if (isCloud) {
				futures.add(java.util.concurrent.CompletableFuture.runAsync(task, executor));
			} else {
				executor.execute(task);
			}
		}
		if (isCloud && !futures.isEmpty()) {
			java.util.concurrent.CompletableFuture.allOf(futures.toArray(new java.util.concurrent.CompletableFuture[0])).join();
		}
	}

	public void setRepeat(Boolean repeat) {
		String repeatFile = path + "repeat";
		File file = new File(repeatFile);
		if (file.exists()) {
			file.delete();
		}
		try {
			file.createNewFile();
		} catch (IOException e) {
			log.error("创建文件错误!", e);
		}
		try (FileOutputStream fileOutputStream = new FileOutputStream(file)) {
			if (repeat) {
				fileOutputStream.write("1".getBytes());
			} else {
				fileOutputStream.write("0".getBytes());
			}
			fileOutputStream.flush();
			fileOutputStream.close();
		} catch (IOException e) {
			log.error("创建文件错误!", e);
		}
		;
		this.repeat = repeat;
	}

	public Boolean getRepeat() {
		return this.repeat;
	}

	public Collection<DownloadTaskStatus> getDownloadTasks() {
		return downloadTasks.values();
	}

	public DownloadTaskStatus getDownloadTask(Long id) {
		return id != null ? downloadTasks.get(id) : null;
	}

	public void clearDownloadTasks() {
		downloadTasks.clear();
	}

	public boolean isSingleKnownArtist(String artist) {
		if (artist == null || artist.trim().isEmpty()) {
			return false;
		}
		String clean = artist.trim();
		if ("群星".equals(clean) || "Various Artists".equalsIgnoreCase(clean) || "未知歌手".equals(clean) || "未知".equals(clean)) {
			return false;
		}
		// 检查是否包含多歌手常见分隔符：/、\、&、,、，、;、；、、以及 feat./ft.
		if (clean.contains("/") || clean.contains("\\") || clean.contains("&") 
				|| clean.contains(",") || clean.contains("，") || clean.contains(";") || clean.contains("；")
				|| clean.contains("、") || clean.toLowerCase().contains("feat.") || clean.toLowerCase().contains("ft.")) {
			return false;
		}
		return true;
	}

	@lombok.Data
	public static class CustomDownloadRequest {
		private String id;
		private String name;
		private String artist;
		private String album;
		private String url;
		private java.util.Map<String, String> headers;
		private String lyric;
		private String cover;
		private String source; // 🌟 音源来源: "musicfree" 或特定插件标识
		private Boolean force; // 🌟 是否人工允许强制落盘
	}

	public DownloadTaskStatus downloadCustomSong(CustomDownloadRequest request) {
		if (request == null || StringUtils.isBlank(request.getUrl())) {
			return null;
		}
		String targetUrl = request.getUrl().trim();
		if (targetUrl.contains("/stream/online?") || targetUrl.contains("/plugin/proxy?")) {
			try {
				int idx = targetUrl.indexOf("url=");
				if (idx != -1) {
					String sub = targetUrl.substring(idx + 4);
					int amp = sub.indexOf('&');
					if (amp != -1) sub = sub.substring(0, amp);
					targetUrl = java.net.URLDecoder.decode(sub, java.nio.charset.StandardCharsets.UTF_8.name());
				}
			} catch (Exception ignored) {}
		}
		request.setUrl(targetUrl);
		String trackName = StringUtils.defaultIfBlank(request.getName(), "未知歌曲");
		String artist = StringUtils.defaultIfBlank(request.getArtist(), "未知歌手");
		String album = StringUtils.defaultIfBlank(request.getAlbum(), "单曲");

		long syntheticId = Math.abs((long) (request.getId() != null ? request.getId().hashCode() : (trackName + artist).hashCode()));
		if (syntheticId == 0) syntheticId = System.currentTimeMillis();

		DownloadTaskStatus taskStatus = downloadTasks.get(syntheticId);
		if (taskStatus == null) {
			taskStatus = new DownloadTaskStatus(syntheticId, trackName, "PENDING", null, System.currentTimeMillis(), null);
			downloadTasks.put(syntheticId, taskStatus);
		}

		if (!Boolean.TRUE.equals(request.getForce()) && !repeat && downloadHistoryDAO.isSongDownloaded(syntheticId)) {
			taskStatus.setStatus("SKIP");
			taskStatus.setErrorMsg("该歌曲已存在于本地磁盘中，跳过重复下载");
			return taskStatus;
		}

		final long finalId = syntheticId;
		final DownloadTaskStatus finalTaskStatus = taskStatus;

		executor.execute(() -> {
			finalTaskStatus.setStatus("DOWNLOADING");
			try {
				String dir = this.path + "__曲库__/";
				if (isSingleKnownArtist(artist)) {
					dir = this.path + FileUtils.getValidatedPathName(artist.trim()) + "/";
				}
				File dirFile = new File(dir);
				if (!dirFile.exists()) dirFile.mkdirs();

				String fileName = FileUtils.getValidatedPathName(artist + " - " + trackName);
				String ext = getType(request.getUrl(), null);
				if (StringUtils.isBlank(ext) || ext.length() > 5) ext = ".mp3";
				File file = Paths.get(dir, fileName + ext).toFile();

				java.util.Map<String, String> headers = request.getHeaders() != null ? request.getHeaders() : new java.util.HashMap<>();
				java.io.InputStream in = HttpClientUtil.getInputStream(request.getUrl(), headers);
				if (in == null) throw new RuntimeException("无法从目标音源拉取音频流");

				FileUtils.writeToFile(file.toPath(), in);

				// 🛑 核心防污染拦截：如果音频文件缺失、大小为0、或在非强制模式下小于 1.25MB (1,250,000 字节) 试听片段，统一拒绝落盘入库并清理残留
				long sz = file.exists() ? file.length() : 0L;
				if (!file.exists() || sz == 0) {
					try { if (file.exists()) file.delete(); } catch (Exception ignored) {}
					finalTaskStatus.setStatus("FAILED");
					finalTaskStatus.setErrorMsg("音频流为空或下载失败");
					return;
				}
				if (!Boolean.TRUE.equals(request.getForce()) && sz < 1250000) {
					log.warn("检测到外部歌曲: {} 音频缺失或属于 30s VIP 试听片段 (大小: {} 字节)，自动擦除并拒绝入库!", fileName, sz);
					try { if (file.exists()) file.delete(); } catch (Exception ignored) {}
					File residualLrc = Paths.get(dir, fileName + ".lrc").toFile();
					try { if (residualLrc.exists()) residualLrc.delete(); } catch (Exception ignored) {}
					finalTaskStatus.setStatus("SKIP");
					finalTaskStatus.setErrorMsg("音频文件过小或属于 30s 试听片段 (大小: " + sz + " 字节)，已自动拦截");
					return;
				}

				TagUtils.setTags(file, trackName, artist, album);

				if (!com.wyy.utils.LyricUtils.isPlaceholderOrEmpty(request.getLyric())) {
					try {
						FileUtils.writeToFile(Paths.get(dir, fileName + ".lrc"), request.getLyric().getBytes("UTF-8"));
					} catch (Exception ignored) {}
				}

				finalTaskStatus.setStatus("SUCCESS");
				finalTaskStatus.setFilePath(file.getAbsolutePath());

				String source = StringUtils.defaultIfBlank(request.getSource(), "musicfree");
				downloadHistoryDAO.addRecord(
						finalId,
						trackName,
						artist,
						album,
						file.getAbsolutePath(),
						file.length(),
						"standard",
						"SUCCESS",
						source
				);
				log.info("外部音源 {} (source={}) 下载并落盘完成: {}", trackName, source, file.getAbsolutePath());
			} catch (Exception e) {
				log.warn("外部音源下载失败: name={}, url={}, error={}", trackName, request.getUrl(), e.getMessage());
				finalTaskStatus.setStatus("FAILED");
				finalTaskStatus.setErrorMsg(e.getMessage());
			}
		});

		return taskStatus;
	}

}
