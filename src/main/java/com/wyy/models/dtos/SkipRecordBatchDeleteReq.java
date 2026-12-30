package com.wyy.models.dtos;

import lombok.Data;
import java.util.List;

/**
 * Request payload for deleting/resetting one or more skip records.
 */
@Data
public class SkipRecordBatchDeleteReq {
    private List<String> trackKeys;
}
