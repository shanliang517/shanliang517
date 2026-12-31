package com.reminderbox.store;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 任务 JSON 与 {@link Task} 之间的转换。
 *
 * <p>HTTP 写入走严格模式：结构不对直接抛 {@link IllegalArgumentException}，
 * 由接口层转换成 400；启动读取走宽松模式：单条损坏只跳过该条。</p>
 */
public final class TaskJson {
    private TaskJson() {
    }

    public static List<Task> parseList(Object value) {
        if (!(value instanceof List<?>)) {
            throw new IllegalArgumentException("tasks 不是数组");
        }
        List<Task> result = new ArrayList<Task>();
        for (Object element : (List<?>) value) {
            if (!(element instanceof Map<?, ?>)) {
                throw new IllegalArgumentException("tasks 的元素必须是对象");
            }
            result.add(fromMap(asStringMap((Map<?, ?>) element), true));
        }
        return result;
    }

    public static List<Task> parseStoredList(Object value) {
        List<Task> result = new ArrayList<Task>();
        if (!(value instanceof List<?>)) {
            return result;
        }
        for (Object element : (List<?>) value) {
            if (!(element instanceof Map<?, ?>)) {
                continue;
            }
            try {
                result.add(fromMap(asStringMap((Map<?, ?>) element), false));
            } catch (RuntimeException invalidEntry) {
                // 单条数据损坏时跳过，其余任务仍可用。
            }
        }
        return result;
    }

    public static Map<String, Object> toMap(Task task) {
        LinkedHashMap<String, Object> map = new LinkedHashMap<String, Object>();
        map.put("id", task.id());
        map.put("text", task.text());
        map.put("note", task.note());
        map.put("module", task.module());
        map.put("images", new ArrayList<Object>(task.images()));
        map.put("status", task.status());
        map.put("createdAt", task.createdAt());
        map.put("updatedAt", task.updatedAt());
        map.put("testedAt", task.testedAt());
        map.put("archivedAt", task.archivedAt());
        List<Object> feedbacks = new ArrayList<Object>();
        for (Feedback feedback : task.feedbacks()) {
            feedbacks.add(feedbackToMap(feedback));
        }
        map.put("feedbacks", feedbacks);
        map.put("linkedTaskIds", new ArrayList<Object>(task.linkedTaskIds()));
        List<Object> steps = new ArrayList<Object>();
        for (Step step : task.steps()) {
            steps.add(stepToMap(step));
        }
        map.put("steps", steps);
        map.put("pointsTotal", task.pointsTotal());
        map.put("pointsAllocated", task.pointsAllocated());
        return map;
    }

    public static List<Map<String, Object>> toMaps(List<Task> tasks) {
        List<Map<String, Object>> result = new ArrayList<Map<String, Object>>(tasks.size());
        for (Task task : tasks) {
            result.add(toMap(task));
        }
        return result;
    }

    private static Map<String, Object> feedbackToMap(Feedback feedback) {
        LinkedHashMap<String, Object> map = new LinkedHashMap<String, Object>();
        map.put("id", feedback.id());
        map.put("text", feedback.text());
        map.put("images", new ArrayList<Object>(feedback.images()));
        map.put("createdAt", feedback.createdAt());
        return map;
    }

    private static Map<String, Object> stepToMap(Step step) {
        LinkedHashMap<String, Object> map = new LinkedHashMap<String, Object>();
        map.put("id", step.id());
        map.put("text", step.text());
        map.put("done", step.done());
        return map;
    }

    /** 任务点：结构不对的条目直接跳过，避免一条坏数据拖垮整个任务。 */
    private static List<Step> steps(Object value) {
        List<Step> result = new ArrayList<Step>();
        if (!(value instanceof List<?>)) {
            return result;
        }
        for (Object element : (List<?>) value) {
            if (!(element instanceof Map<?, ?>)) {
                continue;
            }
            Map<String, Object> map = asStringMap((Map<?, ?>) element);
            result.add(new Step(
                    map.get("id") instanceof String ? (String) map.get("id") : "",
                    stringOrEmpty(map.get("text")),
                    Boolean.TRUE.equals(map.get("done"))));
        }
        return result;
    }

    private static Task fromMap(Map<String, Object> map, boolean strict) {
        Object id = map.get("id");
        if (!(id instanceof String) || ((String) id).trim().isEmpty()) {
            throw new IllegalArgumentException("任务缺少 id");
        }
        String status = optionalString(map.get("status"), "status", strict);

        return new Task(
                (String) id,
                stringOrEmpty(map.get("text")),
                stringOrEmpty(map.get("note")),
                stringList(map.get("images")),
                status == null ? "todo" : status,
                optionalLong(map.get("createdAt"), "createdAt", strict),
                optionalLong(map.get("updatedAt"), "updatedAt", strict),
                optionalLong(map.get("testedAt"), "testedAt", strict),
                optionalLong(map.get("archivedAt"), "archivedAt", strict),
                feedbacks(map.get("feedbacks")),
                stringList(map.get("linkedTaskIds")),
                optionalDouble(map.get("pointsTotal"), "pointsTotal", strict),
                optionalDouble(map.get("pointsAllocated"), "pointsAllocated", strict),
                stringOrEmpty(map.get("module")),
                steps(map.get("steps")));
    }

    private static List<Feedback> feedbacks(Object value) {
        List<Feedback> result = new ArrayList<Feedback>();
        if (!(value instanceof List<?>)) {
            return result;
        }
        for (Object element : (List<?>) value) {
            if (!(element instanceof Map<?, ?>)) {
                continue;
            }
            Map<String, Object> map = asStringMap((Map<?, ?>) element);
            result.add(new Feedback(
                    map.get("id") instanceof String ? (String) map.get("id") : "",
                    stringOrEmpty(map.get("text")),
                    stringList(map.get("images")),
                    optionalLong(map.get("createdAt"), "feedbacks.createdAt", false)));
        }
        return result;
    }

    private static List<String> stringList(Object value) {
        List<String> result = new ArrayList<String>();
        if (!(value instanceof List<?>)) {
            return result;
        }
        for (Object element : (List<?>) value) {
            if (element instanceof String) {
                result.add((String) element);
            }
        }
        return result;
    }

    private static String stringOrEmpty(Object value) {
        return value instanceof String ? (String) value : "";
    }

    private static String optionalString(Object value, String field, boolean strict) {
        if (value == null) {
            return null;
        }
        if (value instanceof String) {
            return (String) value;
        }
        if (strict) {
            throw new IllegalArgumentException(field + " 必须是字符串");
        }
        return null;
    }

    private static Long optionalLong(Object value, String field, boolean strict) {
        if (value == null) {
            return null;
        }
        if (value instanceof Number) {
            return Long.valueOf(((Number) value).longValue());
        }
        if (strict) {
            throw new IllegalArgumentException(field + " 必须是数字或 null");
        }
        return null;
    }

    private static Double optionalDouble(Object value, String field, boolean strict) {
        if (value == null) {
            return null;
        }
        if (value instanceof Number) {
            return Double.valueOf(((Number) value).doubleValue());
        }
        if (strict) {
            throw new IllegalArgumentException(field + " 必须是数字或 null");
        }
        return null;
    }

    private static Map<String, Object> asStringMap(Map<?, ?> source) {
        LinkedHashMap<String, Object> copy = new LinkedHashMap<String, Object>();
        for (Map.Entry<?, ?> entry : source.entrySet()) {
            if (!(entry.getKey() instanceof String)) {
                throw new IllegalArgumentException("任务对象的键必须是字符串");
            }
            copy.put((String) entry.getKey(), entry.getValue());
        }
        return copy;
    }
}
