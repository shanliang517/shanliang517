package com.reminderbox;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** 企业微信群机器人客户端：发送 markdown 文本和 base64 + md5 图片消息。 */
public final class WeCom {
    private static final int MAX_IMAGE_BYTES = 2 * 1024 * 1024;
    private static final DateTimeFormatter REMINDER_TIME = DateTimeFormatter.ofPattern("MM-dd HH:mm");
    private static final DateTimeFormatter MONTH_DAY = DateTimeFormatter.ofPattern("MM-dd");
    private static final String[] WEEKDAYS = {"一", "二", "三", "四", "五", "六", "日"};

    private final Log log;

    public WeCom(Log log) {
        this.log = log;
    }

    /**
     * 推送一条到期提醒。先发 markdown，再发最多前三张图片。
     * 任一众接口请求失败都返回 false，调度器会在下一轮重试，且不会写防重键。
     */
    public boolean sendItem(String webhookUrl, Map<String, Object> item) {
        if (webhookUrl == null || webhookUrl.trim().isEmpty()) {
            return false;
        }
        try {
            Long dueAtValue = Store.asLong(item.get("dueAt"));
            long dueAt = dueAtValue == null ? 0L : dueAtValue.longValue();
            String when = REMINDER_TIME.format(Instant.ofEpochMilli(dueAt).atZone(ZoneId.systemDefault()));
            String text = trimmedText(item.get("text"), "图片提醒");
            String content = "**⏰ 提醒**\n> " + text
                    + "\n> <font color=\"comment\">" + when + "</font>";

            if (!sendMarkdown(webhookUrl, content)) {
                return false;
            }

            int imageCount = 0;
            for (Object image : images(item)) {
                if (imageCount >= 3) {
                    break;
                }
                imageCount++;
                sendImage(webhookUrl, image);
            }
            log.info("已推送：" + abbreviate(text, 30));
            return true;
        } catch (Exception error) {
            log.error("推送失败", error);
            return false;
        }
    }

    /** 发送一条 markdown 消息；任何网络或企微业务错误都返回 false，由调度器下一轮重试。 */
    public boolean sendMarkdown(String webhookUrl, String content) {
        if (webhookUrl == null || webhookUrl.trim().isEmpty()) {
            return false;
        }
        try {
            LinkedHashMap<String, Object> markdown = new LinkedHashMap<String, Object>();
            markdown.put("content", content);
            LinkedHashMap<String, Object> payload = new LinkedHashMap<String, Object>();
            payload.put("msgtype", "markdown");
            payload.put("markdown", markdown);
            postJson(webhookUrl, payload);
            return true;
        } catch (Exception error) {
            log.error("推送失败", error);
            return false;
        }
    }

    /**
     * 推送上周周任务汇总。按 testedAt 列出内容、测试日期、当前状态、备注和反馈条数；
     * 图片可选，任务与反馈里的图片合计最多推送九张，无效或超过 2 MB 的图片只跳过当前一张。
     */
    public boolean sendTaskWeeklySummary(String webhookUrl, List<Map<String, Object>> tasks,
            LocalDate weekStart, LocalDate weekEnd) {
        if (webhookUrl == null || webhookUrl.trim().isEmpty()) {
            return false;
        }
        try {
            StringBuilder content = new StringBuilder();
            content.append("**📋 周任务**\n");
            content.append("> <font color=\"comment\">")
                    .append(MONTH_DAY.format(weekStart)).append(" 至 ")
                    .append(MONTH_DAY.format(weekEnd))
                    .append(" · 共 ").append(tasks.size()).append(" 项</font>");

            ZoneId zone = ZoneId.systemDefault();
            double pointsTotalSum = 0d;
            double pointsAllocatedSum = 0d;
            int pointsCount = 0;
            for (Map<String, Object> task : tasks) {
                Long testedAtValue = Store.asLong(task.get("testedAt"));
                if (testedAtValue == null) {
                    continue;
                }
                ZonedDateTime testedAt = Instant.ofEpochMilli(testedAtValue.longValue()).atZone(zone);
                String text = trimmedText(task.get("text"), "未命名任务");
                content.append("\n> ").append(MONTH_DAY.format(testedAt))
                        .append(" 周").append(WEEKDAYS[testedAt.getDayOfWeek().getValue() - 1])
                        .append("：").append(text)
                        .append(" 【").append(statusLabel(task.get("status"))).append("】");

                String note = trimmedText(task.get("note"), "");
                if (!note.isEmpty()) {
                    content.append("\n> <font color=\"comment\">备注：")
                            .append(note).append("</font>");
                }
                // 积分：提测后分次发放，归档前应全部分配完
                Double pointsTotal = numberValue(task.get("pointsTotal"));
                if (pointsTotal != null) {
                    double total = pointsTotal.doubleValue();
                    Double allocatedValue = numberValue(task.get("pointsAllocated"));
                    double allocated = allocatedValue == null ? 0d : allocatedValue.doubleValue();
                    pointsCount++;
                    pointsTotalSum += total;
                    pointsAllocatedSum += allocated;
                    content.append("\n> <font color=\"comment\">积分：总 ")
                            .append(formatPoints(total))
                            .append(" · 已分配 ").append(formatPoints(allocated))
                            .append(" · 未分配 ").append(formatPoints(total - allocated))
                            .append("</font>");
                }
                int feedbackCount = feedbacks(task).size();
                if (feedbackCount > 0) {
                    content.append("\n> <font color=\"comment\">反馈 ")
                            .append(feedbackCount).append(" 条</font>");
                }
            }

            if (pointsCount > 0) {
                content.append("\n> **合计积分：总 ").append(formatPoints(pointsTotalSum))
                        .append(" · 已分配 ").append(formatPoints(pointsAllocatedSum))
                        .append(" · 未分配 ").append(formatPoints(pointsTotalSum - pointsAllocatedSum))
                        .append("**");
            }

            if (!sendMarkdown(webhookUrl, content.toString())) {
                return false;
            }

            int imageSlots = 0;
            int sentImages = 0;
            for (Map<String, Object> task : tasks) {
                for (Object image : images(task)) {
                    if (imageSlots >= 9) {
                        break;
                    }
                    imageSlots++;
                    if (sendImage(webhookUrl, image)) {
                        sentImages++;
                    }
                }
                if (imageSlots >= 9) {
                    break;
                }
                for (Map<String, Object> feedback : feedbacks(task)) {
                    for (Object image : images(feedback)) {
                        if (imageSlots >= 9) {
                            break;
                        }
                        imageSlots++;
                        if (sendImage(webhookUrl, image)) {
                            sentImages++;
                        }
                    }
                    if (imageSlots >= 9) {
                        break;
                    }
                }
                if (imageSlots >= 9) {
                    break;
                }
            }
            log.info("已推送周任务汇总：" + tasks.size() + " 项任务，" + sentImages + " 张图片");
            return true;
        } catch (Exception error) {
            log.error("周任务汇总推送失败", error);
            return false;
        }
    }

    /** 任务状态的中文名称，和前端保持一致。 */
    private static String statusLabel(Object status) {
        if ("todo".equals(status)) {
            return "待完成";
        }
        if ("pending_test".equals(status)) {
            return "待开发测试";
        }
        if ("tested".equals(status)) {
            return "已提测";
        }
        if ("feedback".equals(status)) {
            return "反馈解决中";
        }
        if ("archived".equals(status)) {
            return "已归档";
        }
        return "未知状态";
    }

    /** 读取任务的反馈数组；字段缺失或类型不对时当作空数组。 */
    private static List<Map<String, Object>> feedbacks(Map<String, Object> task) {
        Object value = task.get("feedbacks");
        if (!(value instanceof List<?>)) {
            return Collections.emptyList();
        }
        List<Map<String, Object>> result = new ArrayList<Map<String, Object>>();
        for (Object element : (List<?>) value) {
            if (element instanceof Map<?, ?>) {
                LinkedHashMap<String, Object> copy = new LinkedHashMap<String, Object>();
                for (Map.Entry<?, ?> entry : ((Map<?, ?>) element).entrySet()) {
                    if (entry.getKey() instanceof String) {
                        copy.put((String) entry.getKey(), entry.getValue());
                    }
                }
                result.add(copy);
            }
        }
        return result;
    }

    /** 解码 dataURL，检查 2 MB 上限，再按企微要求发送原始字节的 base64 和 md5。 */
    private boolean sendImage(String webhookUrl, Object imageValue) throws IOException {
        if (!(imageValue instanceof String)) {
            log.info("图片 dataURL 无效，已跳过");
            return false;
        }
        String dataUrl = (String) imageValue;
        int comma = dataUrl.indexOf(',');
        if (comma < 0) {
            log.info("图片 dataURL 无效，已跳过");
            return false;
        }

        byte[] raw;
        try {
            raw = Base64.getDecoder().decode(dataUrl.substring(comma + 1));
        } catch (IllegalArgumentException invalidBase64) {
            log.info("图片 base64 无效，已跳过");
            return false;
        }
        if (raw.length > MAX_IMAGE_BYTES) {
            log.info("图片超过 2MB，已跳过");
            return false;
        }

        LinkedHashMap<String, Object> image = new LinkedHashMap<String, Object>();
        image.put("base64", Base64.getEncoder().encodeToString(raw));
        image.put("md5", md5Hex(raw));
        LinkedHashMap<String, Object> payload = new LinkedHashMap<String, Object>();
        payload.put("msgtype", "image");
        payload.put("image", image);
        postJson(webhookUrl, payload);
        return true;
    }

    /** 企微业务失败也常返回 HTTP 200，因此除了 HTTP 状态还必须检查响应 errcode。 */
    private void postJson(String url, Map<String, Object> payload) throws IOException {
        byte[] body = Json.stringify(payload).getBytes(StandardCharsets.UTF_8);
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        try {
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(10_000);
            connection.setReadTimeout(10_000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setRequestProperty("Accept", "application/json");
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream output = connection.getOutputStream()) {
                output.write(body);
            }

            int status = connection.getResponseCode();
            InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            String response = stream == null ? "" : readUtf8(stream);
            if (status < 200 || status >= 300) {
                throw new IOException("企微 HTTP 状态码为 " + status);
            }

            Object parsed;
            try {
                parsed = Json.parse(response.trim().isEmpty() ? "{}" : response);
            } catch (RuntimeException invalidJson) {
                throw new IOException("企微返回了非法 JSON", invalidJson);
            }
            if (!(parsed instanceof Map<?, ?>)) {
                throw new IOException("企微响应不是 JSON 对象");
            }
            Map<?, ?> result = (Map<?, ?>) parsed;
            Object errorCode = result.get("errcode");
            if (!(errorCode instanceof Number) || ((Number) errorCode).longValue() != 0L) {
                throw new IOException("errcode=" + errorCode + " errmsg=" + result.get("errmsg"));
            }
        } finally {
            connection.disconnect();
        }
    }

    private static String readUtf8(InputStream stream) throws IOException {
        try (InputStream input = stream) {
            return new String(Io.readAll(input), StandardCharsets.UTF_8);
        }
    }

    private static List<Object> images(Map<String, Object> item) {
        Object value = item.get("images");
        if (value instanceof List<?>) {
            return new ArrayList<Object>((List<?>) value);
        }
        return Collections.emptyList();
    }

    private static String trimmedText(Object value, String fallback) {
        String text = value instanceof String ? ((String) value).trim() : "";
        return text.isEmpty() ? fallback : text;
    }

    /** 读取积分字段；缺失或不是数字时返回 null，汇总时跳过。 */
    private static Double numberValue(Object value) {
        return value instanceof Number ? Double.valueOf(((Number) value).doubleValue()) : null;
    }

    /** 积分保留两位小数，并去掉多余的 0（12.50 → 12.5，12.00 → 12）。 */
    private static String formatPoints(double value) {
        return BigDecimal.valueOf(value)
                .setScale(2, RoundingMode.HALF_UP)
                .stripTrailingZeros()
                .toPlainString();
    }

    private static String abbreviate(String text, int maxLength) {
        return text.length() <= maxLength ? text : text.substring(0, maxLength);
    }

    private static String md5Hex(byte[] bytes) throws IOException {
        try {
            byte[] digest = MessageDigest.getInstance("MD5").digest(bytes);
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte value : digest) {
                hex.append(String.format("%02x", value & 0xff));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException impossible) {
            // JDK 规范要求实现 MD5；若运行环境裁掉了该算法，按图片发送失败处理。
            throw new IOException("当前 JDK 不支持 MD5", impossible);
        }
    }
}
