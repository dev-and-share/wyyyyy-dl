package com.wyy.controller;

import com.wyy.dao.ISkipRecordRepository;
import com.wyy.enums.CommonRespInfo;
import com.wyy.models.common.RespEntity;
import com.wyy.models.dtos.SkipRecordBatchDeleteReq;
import com.wyy.models.dtos.SkipRecordItem;
import com.wyy.models.dtos.SkipRecordReportReq;
import com.wyy.service.AuthContextService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * REST API controller for manual music skip records.
 */
@Slf4j
@RestController
@RequestMapping("/v3/skip-records")
public class SkipRecordController {

    private final ISkipRecordRepository repository;

    @Autowired(required = false)
    private AuthContextService authContextService;

    public SkipRecordController(ISkipRecordRepository repository) {
        this.repository = repository;
    }

    private String resolveUserEmail() {
        if (authContextService == null) {
            return "default_admin";
        }
        String email = authContextService.getCurrentUserEmail();
        return (email == null || email.isBlank()) ? "default_admin" : email;
    }

    @PostMapping("/report")
    public RespEntity<SkipRecordItem> reportSkip(@RequestBody(required = false) SkipRecordReportReq req) {
        if (req == null || ((req.getSongName() == null || req.getSongName().isBlank())
                && (req.getSongId() == null || req.getSongId().isBlank()))) {
            return RespEntity.apply(CommonRespInfo.NOT_LEGAL_PARAM.getCode(), "Track info is required", null);
        }
        SkipRecordItem saved = repository.recordSkip(resolveUserEmail(), req);
        if (saved == null) {
            return RespEntity.apply(CommonRespInfo.SERVICE_EXECUTION_ERROR.getCode(), "Failed to record skip", null);
        }
        return RespEntity.apply(CommonRespInfo.SUCCESS, saved);
    }

    @GetMapping("/list")
    public RespEntity<Map<String, Object>> listRecords(
            @RequestParam(value = "keyword", required = false, defaultValue = "") String keyword,
            @RequestParam(value = "minCount", required = false, defaultValue = "1") int minCount,
            @RequestParam(value = "sort", required = false, defaultValue = "count") String sort,
            @RequestParam(value = "limit", required = false, defaultValue = "300") int limit) {
        String userEmail = resolveUserEmail();
        List<SkipRecordItem> items = repository.listRecords(userEmail, keyword, minCount, sort, limit);
        int total = repository.countRecords(userEmail, keyword, minCount);
        int totalSkips = repository.sumSkipCount(userEmail);
        Map<String, Object> data = new HashMap<>();
        data.put("items", items);
        data.put("total", total);
        data.put("totalSkips", totalSkips);
        return RespEntity.apply(CommonRespInfo.SUCCESS, data);
    }

    @PostMapping("/delete")
    public RespEntity<Map<String, Object>> deleteRecords(@RequestBody(required = false) SkipRecordBatchDeleteReq req) {
        if (req == null || req.getTrackKeys() == null || req.getTrackKeys().isEmpty()) {
            return RespEntity.apply(CommonRespInfo.NOT_LEGAL_PARAM.getCode(), "trackKeys is required", null);
        }
        int deleted = repository.deleteByTrackKeys(resolveUserEmail(), req.getTrackKeys());
        Map<String, Object> data = new HashMap<>();
        data.put("deleted", deleted);
        return RespEntity.apply(CommonRespInfo.SUCCESS, data);
    }

    @PostMapping("/clear")
    public RespEntity<Map<String, Object>> clearRecords() {
        int deleted = repository.clearAll(resolveUserEmail());
        Map<String, Object> data = new HashMap<>();
        data.put("deleted", deleted);
        return RespEntity.apply(CommonRespInfo.SUCCESS, data);
    }
}
