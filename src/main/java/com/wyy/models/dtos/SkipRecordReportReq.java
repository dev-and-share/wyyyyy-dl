package com.wyy.models.dtos;

import lombok.Data;

/**
 * Request payload for reporting a single manual track skip event.
 */
@Data
public class SkipRecordReportReq {
    private String trackKey;
    private String songId;
    private String songName;
    private String artist;
    private String album;
    private String coverUrl;
    private Boolean isLocal;
    private String filePath;
    private String sourcePlaylistId;
    private Double skipAtSec;
    private Double durationSec;
    private Long skippedAt;
}
