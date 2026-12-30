package com.reminderbox.config;

import com.reminderbox.core.JsonFile;
import com.reminderbox.core.Log;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalTime;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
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
    private final Path tasksFile;
    private final Path logFile;

    private final int port;
    private final String webhookUrl;
    private final int intervalSeconds;
    private final boolean weeklyEnabled;
    private final int weeklyWeekday;
    private final LocalTime weeklyTime;
    private final boolean dailyEnabled;
    private final List<Integer> dailyWeekdays;
    private final LocalTime dailyTime;

    private Config(Path root, Map<String, Object> values, Log log) {
        this.configFile = root.resolve("config.json");
        Path dataDirectory = root.resolve("data");
        this.storeFile = dataDirectory.resolve("store.json");
        this.sentFile = dataDirectory.resolve("sent.json");
        this.tasksFile = dataDirectory.resolve("tasks.json");
        this.logFile = dataDirectory.resolve("service.log");

        this.port = validPort(intValue(values.get("port"), 8765), log);
        this.webhookUrl = stringValue(values.get("webhook_url"), "").trim();
        this.intervalSeconds = Math.max(5, intValue(values.get("interval_seconds"), 15));

        Map<String, Object> weekly = objectValue(values.get("weekly_summary"));
        this.weeklyEnabled = booleanValue(weekly.get("enabled"), true);
        this.weeklyWeekday = validWeekday(intValue(weekly.get("weekday"), 2),
                "weekly_summary.weekday", log);
        this.weeklyTime = validTime(stringValue(weekly.get("time"), "09:30"),
                "weekly_summary.time", LocalTime.of(9, 30), log);

        Map<String, Object> daily = objectValue(values.get("daily_reminder"));
        this.dailyEnabled = booleanValue(daily.get("enabled"), true);
        this.dailyWeekdays = validWeekdays(daily.get("weekdays"), log);
        this.dailyTime = validTime(stringValue(daily.get("time"), "08:30"),
                "daily_reminder.time", LocalTime.of(8, 30), log);
    }

    /**
     * 首次运行写默认配置；已有配置只读取用户值，缺失字段补默认值并回写，
     * 这样旧版本升级后能在 config.json 里直接看到 daily_reminder 等新字段。
     * 配置损坏时记录日志并使用默认值，不回写，避免覆盖用户手工修改的文件。
     */
    public static Config load(Path root, Log log) throws IOException {
        Path configPath = root.resolve("config.json");
        if (!Files.exists(configPath)) {
            Map<String, Object> defaults = defaultValues();
            JsonFile.write(configPath, defaults);
            return new Config(root, defaults, log);
        }

        Map<String, Object> values = Collections.emptyMap();
        boolean readable = false;
        try {
            Object parsed = JsonFile.read(configPath);
            if (parsed instanceof Map<?, ?>) {
                values = stringMap((Map<?, ?>) parsed);
                readable = true;
            } else {
                log.info("config.json 顶层不是对象，本次使用默认配置");
            }
        } catch (Exception error) {
            log.error("config.json 读取失败，本次使用默认配置", error);
        }

        Map<String, Object> filled = fillDefaults(values);
        if (readable && filled != values) {
            try {
                JsonFile.write(configPath, filled);
                log.info("config.json 缺少新字段，已补上默认值");
            } catch (IOException writeError) {
                log.error("config.json 补默认值失败", writeError);
            }
        }
        return new Config(root, filled, log);
    }

    /** 默认配置的字段顺序也就是首次生成的 config.json 中的顺序。 */
    private static Map<String, Object> defaultValues() {
        LinkedHashMap<String, Object> daily = new LinkedHashMap<String, Object>();
        daily.put("enabled", Boolean.TRUE);
        daily.put("weekdays", defaultWeekdays());
        daily.put("time", "08:30");

        LinkedHashMap<String, Object> weekly = new LinkedHashMap<String, Object>();
        weekly.put("enabled", Boolean.TRUE);
        weekly.put("weekday", Long.valueOf(2));
        weekly.put("time", "09:30");

        LinkedHashMap<String, Object> values = new LinkedHashMap<String, Object>();
        values.put("port", Long.valueOf(8765));
        values.put("webhook_url", "");
        values.put("interval_seconds", Long.valueOf(15));
        values.put("daily_reminder", daily);
        values.put("weekly_summary", weekly);
        return values;
    }

    /** 默认提醒星期：周一到周六。 */
    private static List<Object> defaultWeekdays() {
        List<Object> weekdays = new ArrayList<Object>();
        for (int day = 1; day <= 6; day++) {
            weekdays.add(Long.valueOf(day));
        }
        return weekdays;
    }

    /**
     * 用默认值补全用户配置：缺失的顶层键直接补，daily_reminder / weekly_summary
     * 缺失的内部键也补，已存在的值一概不覆盖，未知键保持不变。
     * 没有任何变化时返回原对象，便于调用方判断是否需要回写文件。
     */
    private static Map<String, Object> fillDefaults(Map<String, Object> source) {
        LinkedHashMap<String, Object> defaults = new LinkedHashMap<String, Object>(defaultValues());
        LinkedHashMap<String, Object> merged = new LinkedHashMap<String, Object>(source);
        boolean changed = false;

        for (Map.Entry<String, Object> entry : defaults.entrySet()) {
            String key = entry.getKey();
            if (!merged.containsKey(key)) {
                merged.put(key, entry.getValue());
                changed = true;
            }
        }

        for (String key : new String[] {"daily_reminder", "weekly_summary"}) {
            Object defaultValue = defaults.get(key);
            Object current = merged.get(key);
            if (current == null) {
                // 显式写成 null 也视为缺失，补上完整的默认段落。
                merged.put(key, defaultValue);
                changed = true;
                continue;
            }
            if (!(current instanceof Map<?, ?>) || !(defaultValue instanceof Map<?, ?>)) {
                continue;
            }
            Map<String, Object> section = stringMap((Map<?, ?>) current);
            boolean sectionChanged = false;
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) defaultValue).entrySet()) {
                if (entry.getKey() instanceof String && !section.containsKey(entry.getKey())) {
                    section.put((String) entry.getKey(), entry.getValue());
                    sectionChanged = true;
                }
            }
            if (sectionChanged) {
                merged.put(key, section);
                changed = true;
            }
        }

        return changed ? merged : source;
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

    private static int validWeekday(int candidate, String fieldName, Log log) {
        if (candidate >= 1 && candidate <= 7) {
            return candidate;
        }
        log.info(fieldName + " 无效，改用 2（周二）");
        return 2;
    }

    /** 提醒星期必须是 1～7 的数字数组；缺失或全部非法时退回周一到周六。 */
    private static List<Integer> validWeekdays(Object value, Log log) {
        List<Integer> result = new ArrayList<Integer>();
        if (value instanceof List<?>) {
            for (Object element : (List<?>) value) {
                if (!(element instanceof Number)) {
                    continue;
                }
                int day = ((Number) element).intValue();
                if (day >= 1 && day <= 7 && !result.contains(Integer.valueOf(day))) {
                    result.add(Integer.valueOf(day));
                }
            }
        }
        if (result.isEmpty()) {
            if (value != null) {
                log.info("daily_reminder.weekdays 无效，改用周一到周六");
            }
            for (int day = 1; day <= 6; day++) {
                result.add(Integer.valueOf(day));
            }
        }
        return result;
    }

    private static LocalTime validTime(String candidate, String fieldName,
            LocalTime fallback, Log log) {
        try {
            // LocalTime.parse 使用 ISO HH:mm 格式，能拒绝 25:00 等非法时间。
            return LocalTime.parse(candidate.trim());
        } catch (DateTimeParseException invalid) {
            log.info(fieldName + " 无效，改用默认值");
            return fallback;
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

    public Path tasksFile() {
        return tasksFile;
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

    public boolean dailyEnabled() {
        return dailyEnabled;
    }

    /** 需要推送每日提醒的星期，1～7 分别表示周一至周日。 */
    public List<Integer> dailyWeekdays() {
        return Collections.unmodifiableList(dailyWeekdays);
    }

    public LocalTime dailyTime() {
        return dailyTime;
    }
}
