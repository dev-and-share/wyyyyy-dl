package com.wyy.dao;

import com.wyy.models.dtos.SkipRecordItem;
import com.wyy.models.dtos.SkipRecordReportReq;
import java.util.List;

/**
 * Repository contract for persisting and querying manual track skip records.
 */
public interface ISkipRecordRepository {
    SkipRecordItem recordSkip(String userEmail, SkipRecordReportReq req);

    List<SkipRecordItem> listRecords(String userEmail, String keyword, int minCount, String sort, int limit);

    int countRecords(String userEmail, String keyword, int minCount);

    int sumSkipCount(String userEmail);

    int deleteByTrackKeys(String userEmail, List<String> trackKeys);

    int clearAll(String userEmail);
}
