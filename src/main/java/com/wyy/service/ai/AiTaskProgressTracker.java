package com.wyy.service.ai;

import org.apache.commons.lang3.StringUtils;
import org.springframework.stereotype.Component;

import java.text.SimpleDateFormat;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

/**
 * ⏱️ AI 创作工坊统一任务进度追踪器 (供原曲分析、编曲推演与追问共用)
 */
@Component
public class AiTaskProgressTracker {

    private final Map<String, Map<String, Object>> progressMap = new ConcurrentHashMap<>();

    public Map<String, Object> getProgress(String taskId) {
        if (StringUtils.isBlank(taskId)) return Collections.emptyMap();
        return progressMap.getOrDefault(taskId, Collections.emptyMap());
    }

    public void record(String taskId, String phase, String line) {
        if (StringUtils.isBlank(taskId)) return;
        Map<String, Object> state = getOrCreateState(taskId);
        state.put("currentPhase", phase);
        String ts = new SimpleDateFormat("HH:mm:ss").format(new Date());
        @SuppressWarnings("unchecked")
        List<String> steps = (List<String>) state.get("steps");
        steps.add("[" + ts + "] " + line);
    }

    public void attachPreview(String taskId, String lyricPreview, String promptPreview) {
        if (StringUtils.isBlank(taskId)) return;
        Map<String, Object> state = getOrCreateState(taskId);
        if (lyricPreview != null) state.put("lyricPreview", lyricPreview);
        if (promptPreview != null) state.put("promptPreview", promptPreview);
    }

    public void finish(String taskId, String phase, String error) {
        if (StringUtils.isBlank(taskId)) return;
        Map<String, Object> state = progressMap.get(taskId);
        if (state != null) {
            state.put("currentPhase", phase);
            state.put("done", true);
            if (StringUtils.isNotBlank(error)) {
                state.put("error", error);
            }
        }
    }

    private Map<String, Object> getOrCreateState(String taskId) {
        return progressMap.computeIfAbsent(taskId, k -> {
            Map<String, Object> m = new ConcurrentHashMap<>();
            m.put("steps", Collections.synchronizedList(new ArrayList<String>()));
            m.put("done", false);
            m.put("error", "");
            return m;
        });
    }
}
