package com.reminderbox;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 服务端提醒影子副本、独立工作记录、周任务和已推送键的线程安全仓库。
 * HTTP 线程会整体替换列表，调度线程会读取列表并更新 sent.json，
 * 因此所有共享状态访问及对应落盘操作都放在 synchronized 临界区内。
 */
public final class Store {
    private final Path storeFile;
    private final Path sentFile;
    private final Path tasksFile;
    private final Log log;

    private List<Map<String, Object>> items = new ArrayList<Map<String, Object>>();
    private List<Map<String, Object>> records = new ArrayList<Map<String, Object>>();
    private List<Map<String, Object>> tasks = new ArrayList<Map<String, Object>>();
    private LinkedHashMap<String, Object> sent = new LinkedHashMap<String, Object>();

    public Store(Path storeFile, Path sentFile, Path tasksFile, Log log) {
        this.storeFile = storeFile;
        this.sentFile = sentFile;
        this.tasksFile = tasksFile;
        this.log = log;
    }

    /** 启动时恢复数据；单个文件损坏只清空对应数据，不影响其他文件和服务的启动。 */
    public synchronized void load() {
        try {
            Object stored = JsonFile.read(storeFile);
            if (stored instanceof Map<?, ?>) {
                Map<?, ?> root = (Map<?, ?>) stored;
                items = readEntries(root.get("items"));
                records = readEntries(root.get("records"));
            }
        } catch (Exception error) {
            log.error("store.json 读取失败，使用空提醒与空工作记录", error);
            items = new ArrayList<Map<String, Object>>();
            records = new ArrayList<Map<String, Object>>();
        }

        try {
            Object storedTasks = JsonFile.read(tasksFile);
            if (storedTasks instanceof Map<?, ?>) {
                tasks = readEntries(((Map<?, ?>) storedTasks).get("tasks"));
            } else if (storedTasks instanceof List<?>) {
                // 兼容直接写成数组的旧格式。
                tasks = readEntries(storedTasks);
            }
        } catch (Exception error) {
            log.error("tasks.json 读取失败，使用空任务列表", error);
            tasks = new ArrayList<Map<String, Object>>();
        }

        try {
            Object storedSent = JsonFile.read(sentFile);
            if (storedSent instanceof Map<?, ?>) {
                sent = new LinkedHashMap<String, Object>();
                for (Map.Entry<?, ?> entry : ((Map<?, ?>) storedSent).entrySet()) {
                    if (entry.getKey() instanceof String) {
                        sent.put((String) entry.getKey(), entry.getValue());
                    }
                }
            }
        } catch (Exception error) {
            log.error("sent.json 读取失败，使用空防重记录", error);
            sent = new LinkedHashMap<String, Object>();
        }
    }

    /**
     * 以浏览器数据为准整体替换 items；records 为 null 表示旧客户端未提供该字段，
     * 此时保留服务端已有工作记录。更新成功后立即写 store.json。
     */
    public synchronized void replaceItems(List<Map<String, Object>> newItems,
            List<Map<String, Object>> newRecords) throws IOException {
        items = copyEntries(newItems);
        if (newRecords != null) {
            records = copyEntries(newRecords);
        }

        LinkedHashMap<String, Object> root = new LinkedHashMap<String, Object>();
        root.put("items", items);
        root.put("records", records);
        root.put("updatedAt", Long.valueOf(System.currentTimeMillis() / 1000L));
        JsonFile.write(storeFile, root);
    }

    public synchronized int count() {
        return items.size();
    }

    /** 周任务以浏览器为准确本，整体替换后写入 data/tasks.json。 */
    public synchronized void replaceTasks(List<Map<String, Object>> newTasks) throws IOException {
        List<Map<String, Object>> copy = copyEntries(newTasks);
        LinkedHashMap<String, Object> root = new LinkedHashMap<String, Object>();
        root.put("tasks", copy);
        root.put("updatedAt", Long.valueOf(System.currentTimeMillis() / 1000L));
        // 先落盘成功再替换内存，避免磁盘写失败后内存与文件不一致。
        JsonFile.write(tasksFile, root);
        tasks = copy;
    }

    /** 返回全部任务的副本，供 HTTP GET 使用。 */
    public synchronized List<Map<String, Object>> tasks() {
        return copyEntries(tasks);
    }

    public synchronized int taskCount() {
        return tasks.size();
    }

    /** 未归档任务数，用于每日提醒里提示还有多少任务没处理完。 */
    public synchronized int unarchivedTaskCount() {
        int count = 0;
        for (Map<String, Object> task : tasks) {
            if (!"archived".equals(task.get("status"))) {
                count++;
            }
        }
        return count;
    }

    /**
     * 查询 testedAt 位于 [startInclusive, endExclusive) 的任务，按提测时间正序排列。
     * 周归属只看最后一次进入「已提测」的时间，feedback 不改变该时间。
     */
    public synchronized List<Map<String, Object>> tasksBetween(long startInclusive, long endExclusive) {
        List<Map<String, Object>> result = new ArrayList<Map<String, Object>>();
        for (Map<String, Object> task : tasks) {
            Long testedAt = asLong(task.get("testedAt"));
            if (testedAt != null && testedAt.longValue() >= startInclusive
                    && testedAt.longValue() < endExclusive) {
                result.add(copyMap(task));
            }
        }
        Collections.sort(result, new Comparator<Map<String, Object>>() {
            @Override
            public int compare(Map<String, Object> left, Map<String, Object> right) {
                Long leftTime = asLong(left.get("testedAt"));
                Long rightTime = asLong(right.get("testedAt"));
                return Long.compare(leftTime.longValue(), rightTime.longValue());
            }
        });
        return result;
    }

    /** 返回未完成且 dueAt 已到期的条目副本，避免推送期间被 HTTP 替换操作影响。 */
    public synchronized List<Map<String, Object>> dueItems(long nowMilliseconds) {
        List<Map<String, Object>> result = new ArrayList<Map<String, Object>>();
        for (Map<String, Object> item : items) {
            Long dueAt = asLong(item.get("dueAt"));
            if (!Boolean.TRUE.equals(item.get("done"))
                    && dueAt != null && dueAt.longValue() <= nowMilliseconds) {
                result.add(copyMap(item));
            }
        }
        return result;
    }

    /** 查询完成时间位于 [startInclusive, endExclusive) 的记录，并按完成时间正序排列。 */
    public synchronized List<Map<String, Object>> recordsBetween(long startInclusive, long endExclusive) {
        List<Map<String, Object>> result = new ArrayList<Map<String, Object>>();
        for (Map<String, Object> record : records) {
            Long doneAt = asLong(record.get("doneAt"));
            if (doneAt != null && doneAt.longValue() >= startInclusive
                    && doneAt.longValue() < endExclusive) {
                result.add(copyMap(record));
            }
        }
        Collections.sort(result, new Comparator<Map<String, Object>>() {
            @Override
            public int compare(Map<String, Object> left, Map<String, Object> right) {
                Long leftTime = asLong(left.get("doneAt"));
                Long rightTime = asLong(right.get("doneAt"));
                return Long.compare(leftTime.longValue(), rightTime.longValue());
            }
        });
        return result;
    }

    public synchronized boolean alreadySent(String key) {
        return sent.containsKey(key);
    }

    /** 推送成功后立即持久化去重键，重启服务也不会重复发送同一提醒或周总结。 */
    public synchronized void markSent(String key) throws IOException {
        sent.put(key, Long.valueOf(System.currentTimeMillis() / 1000L));
        JsonFile.write(sentFile, sent);
    }

    /** JSON 数字统一转成毫秒时间戳使用的 long；非数字返回 null。 */
    public static Long asLong(Object value) {
        return value instanceof Number ? Long.valueOf(((Number) value).longValue()) : null;
    }

    private static List<Map<String, Object>> readEntries(Object value) {
        if (!(value instanceof List<?>)) {
            return new ArrayList<Map<String, Object>>();
        }
        List<Map<String, Object>> result = new ArrayList<Map<String, Object>>();
        for (Object entry : (List<?>) value) {
            if (entry instanceof Map<?, ?>) {
                result.add(copyMap((Map<?, ?>) entry));
            }
        }
        return result;
    }

    private static List<Map<String, Object>> copyEntries(List<Map<String, Object>> source) {
        List<Map<String, Object>> result = new ArrayList<Map<String, Object>>(source.size());
        for (Map<String, Object> entry : source) {
            result.add(copyMap(entry));
        }
        return result;
    }

    private static Map<String, Object> copyMap(Map<?, ?> source) {
        LinkedHashMap<String, Object> result = new LinkedHashMap<String, Object>();
        for (Map.Entry<?, ?> entry : source.entrySet()) {
            if (entry.getKey() instanceof String) {
                result.put((String) entry.getKey(), entry.getValue());
            }
        }
        return result;
    }
}
