package com.wyy.models.dtos;

import lombok.Data;

/**
 * Aggregated manual skip record entity per user and canonical track key.
 */
@Data
public class SkipRecordItem {
    private Long id;
    private String userEmail;
    private String trackKey;
    private String songId;
    private String songName;
    private String artist;
    private String album;
    private String coverUrl;
    private Boolean isLocal;
    private String filePath;
    private String sourcePlaylistId;
    private Integer skipCount;
    private Double lastSkipAtSec;
    private Double avgSkipAtSec;
    private Double lastDurationSec;
    private Long firstSkippedAt;
    private Long lastSkippedAt;
}
