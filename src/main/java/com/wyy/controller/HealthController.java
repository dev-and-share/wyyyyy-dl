package com.wyy.controller;

import java.lang.management.ManagementFactory;
import java.util.HashMap;
import java.util.Map;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.wyy.enums.CommonRespInfo;
import com.wyy.models.common.RespEntity;

/**
 * 🩺 健康检查控制器 (HealthController) — /v3/ 统一规范
 * 供前端探測后端存活状态（服务器离线横幅 / 断线自动重连轮询）。
 * 刻意保持极轻量：不查数据库、不校验 Cookie、无任何外部依赖，
 * 即使存储或登录态异常也能如实反映 JVM 进程存活。
 *
 * @author WYY
 */
@RestController
@RequestMapping("/v3")
public class HealthController {

	@GetMapping("/health")
	public RespEntity<Map<String, Object>> health() {
		Map<String, Object> data = new HashMap<>();
		data.put("status", "UP");
		data.put("timestamp", System.currentTimeMillis());
		data.put("uptimeMs", ManagementFactory.getRuntimeMXBean().getUptime());
		String version = getClass().getPackage().getImplementationVersion();
		if (version != null && !version.isBlank()) {
			data.put("version", version);
		}
		return RespEntity.apply(CommonRespInfo.SUCCESS, data);
	}
}