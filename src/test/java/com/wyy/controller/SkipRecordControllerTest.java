package com.wyy.controller;

import com.wyy.dao.ISkipRecordRepository;
import com.wyy.models.dtos.SkipRecordItem;
import com.wyy.models.dtos.SkipRecordReportReq;
import com.wyy.service.AuthContextService;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(SkipRecordController.class)
@DisplayName("SkipRecordController tests")
public class SkipRecordControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private ISkipRecordRepository repository;

    @MockBean
    private AuthContextService authContextService;

    @Test
    @DisplayName("POST /v3/skip-records/report persists skip record")
    public void testReportSkip() throws Exception {
        SkipRecordItem saved = new SkipRecordItem();
        saved.setTrackKey("ne:1001");
        saved.setSongName("Test Song");
        saved.setSkipCount(2);
        Mockito.when(authContextService.getCurrentUserEmail()).thenReturn("default_admin");
        Mockito.when(repository.recordSkip(anyString(), any(SkipRecordReportReq.class))).thenReturn(saved);

        mockMvc.perform(post("/v3/skip-records/report")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"songId\":\"1001\",\"songName\":\"Test Song\",\"skipAtSec\":12.5,\"durationSec\":210}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.trackKey").value("ne:1001"))
                .andExpect(jsonPath("$.data.skipCount").value(2));
    }

    @Test
    @DisplayName("POST /v3/skip-records/report rejects empty payload")
    public void testReportSkipValidation() throws Exception {
        mockMvc.perform(post("/v3/skip-records/report")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("-100002"));
    }

    @Test
    @DisplayName("GET /list, POST /delete and POST /clear return expected payloads")
    public void testListDeleteAndClear() throws Exception {
        SkipRecordItem item = new SkipRecordItem();
        item.setTrackKey("ne:1001");
        item.setSongName("Skipped Track");
        item.setSkipCount(4);

        Mockito.when(authContextService.getCurrentUserEmail()).thenReturn("default_admin");
        Mockito.when(repository.listRecords(anyString(), anyString(), anyInt(), anyString(), anyInt()))
                .thenReturn(List.of(item));
        Mockito.when(repository.countRecords(anyString(), anyString(), anyInt())).thenReturn(1);
        Mockito.when(repository.sumSkipCount(anyString())).thenReturn(4);
        Mockito.when(repository.deleteByTrackKeys(anyString(), anyList())).thenReturn(1);
        Mockito.when(repository.clearAll(anyString())).thenReturn(1);

        mockMvc.perform(get("/v3/skip-records/list").param("sort", "count"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.total").value(1))
                .andExpect(jsonPath("$.data.totalSkips").value(4))
                .andExpect(jsonPath("$.data.items[0].trackKey").value("ne:1001"));

        mockMvc.perform(post("/v3/skip-records/delete")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"trackKeys\":[\"ne:1001\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.deleted").value(1));

        mockMvc.perform(post("/v3/skip-records/clear")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value("000000"))
                .andExpect(jsonPath("$.data.deleted").value(1));
    }
}
