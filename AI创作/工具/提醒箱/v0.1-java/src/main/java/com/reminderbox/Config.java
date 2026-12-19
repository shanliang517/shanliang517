package com.reminderbox;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalTime;
import java.time.format.DateTimeParseException;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 应用配置与所有本地路径。
 * config.json 和 data/ 以启动时的当前工作目录为根目录，因此既可在源码目录运行，
 * 也可把 ReminderBox.jar 放到任意可写目录运行；web/ 则始终从 jar 内部读取。
 */
public final class Config {
    private final Path configFile;
    private final Path storeFile;
    private final Path sentFile;
    private final Path logFile;

    private final int port;
    private final String webhookUrl;
    private final int intervalSeconds;
    private final boolean weeklyEnabled;
    private final int weeklyWeekday;
    private final LocalTime weeklyTime;

    private Config(Path root, Map<String, Object> values, Log log) {
        this.configFile = root.resolve("config.json");
        Path dataDirectory = root.resolve("data");
        this.storeFile = dataDirectory.resolve("store.json");
        this.sentFile = dataDirectory.resolve("sent.json");
        this.logFile = dataDirectory.resolve("service.log");

        this.port = validPort(intValue(values.get("port"), 8765), log);
        this.webhookUrl = stringValue(values.get("webhook_url"), "").trim();
        this.intervalSeconds = Math.max(5, intValue(values.get("interval_seconds"), 15));

        Map<String, Object> weekly = objectValue(values.get("weekly_summary"));
        this.weeklyEnabled = booleanValue(weekly.get("enabled"), true);
        this.weeklyWeekday = validWeekday(intValue(weekly.get("weekday"), 2), log);
        this.weeklyTime = validTime(stringValue(weekly.get("time"), "09:30"), log);
    }

    /**
     * 首次运行写默认配置；已有配置只读取、不覆盖，缺失字段使用默认值。
     * 配置损坏时记录日志并使用默认值，让页面仍可启动，用户可再手工修复文件。
     */
    public static Config load(Path root, Log log) throws IOException {
        if (!Files.exists(root.resolve("config.json"))) {
            JsonFile.write(root.resolve("config.json"), defaultValues());
            return new Config(root, defaultValues(), log);
        }

        Map<String, Object> values = Collections.emptyMap();
        try {
            Object parsed = JsonFile.read(root.resolve("config.json"));
            if (parsed instanceof Map<?, ?>) {
                values = stringMap((Map<?, ?>) parsed);
            } else {
                log.info("config.json 顶层不是对象，本次使用默认配置");
            }
        } catch (Exception error) {
            log.error("config.json 读取失败，本次使用默认配置", error);
        }
        return new Config(root, values, log);
    }

    /** 默认配置的字段顺序也就是首次生成的 config.json 中的顺序。 */
    private static Map<String, Object> defaultValues() {
        LinkedHashMap<String, Object> weekly = new LinkedHashMap<String, Object>();
        weekly.put("enabled", Boolean.TRUE);
        weekly.put("weekday", Long.valueOf(2));
        weekly.put("time", "09:30");

        LinkedHashMap<String, Object> values = new LinkedHashMap<String, Object>();
        values.put("port", Long.valueOf(8765));
        values.put("webhook_url", "");
        values.put("interval_seconds", Long.valueOf(15));
        values.put("weekly_summary", weekly);
        return values;
    }

    private static Map<String, Object> stringMap(Map<?, ?> source) {
        LinkedHashMap<String, Object> result = new LinkedHashMap<String, Object>();
        for (Map.Entry<?, ?> entry : source.entrySet()) {
            if (entry.getKey() instanceof String) {
                result.put((String) entry.getKey(), entry.getValue());
            }
        }
        return result;
    }

    private static Map<String, Object> objectValue(Object value) {
        if (value instanceof Map<?, ?>) {
            return stringMap((Map<?, ?>) value);
        }
        return Collections.emptyMap();
    }

    private static int intValue(Object value, int fallback) {
        return value instanceof Number ? ((Number) value).intValue() : fallback;
    }

    private static String stringValue(Object value, String fallback) {
        return value instanceof String ? (String) value : fallback;
    }

    private static boolean booleanValue(Object value, boolean fallback) {
        return value instanceof Boolean ? ((Boolean) value).booleanValue() : fallback;
    }

    private static int validPort(int candidate, Log log) {
        if (candidate >= 1 && candidate <= 65535) {
            return candidate;
        }
        log.info("config.json 的 port 无效，改用 8765");
        return 8765;
    }

    private static int validWeekday(int candidate, Log log) {
        if (candidate >= 1 && candidate <= 7) {
            return candidate;
        }
        log.info("weekly_summary.weekday 无效，改用 2（周二）");
        return 2;
    }

    private static LocalTime validTime(String candidate, Log log) {
        try {
            // LocalTime.parse 使用 ISO HH:mm 格式，能拒绝 25:00 等非法时间。
            return LocalTime.parse(candidate.trim());
        } catch (DateTimeParseException invalid) {
            log.info("weekly_summary.time 无效，改用 09:30");
            return LocalTime.of(9, 30);
        }
    }

    public Path configFile() {
        return configFile;
    }

    public Path storeFile() {
        return storeFile;
    }

    public Path sentFile() {
        return sentFile;
    }

    public Path logFile() {
        return logFile;
    }

    public int port() {
        return port;
    }

    public String webhookUrl() {
        return webhookUrl;
    }

    public boolean webhookConfigured() {
        return !webhookUrl.isEmpty();
    }

    public int intervalSeconds() {
        return intervalSeconds;
    }

    public boolean weeklyEnabled() {
        return weeklyEnabled;
    }

    public int weeklyWeekday() {
        return weeklyWeekday;
    }

    public LocalTime weeklyTime() {
        return weeklyTime;
    }
}
