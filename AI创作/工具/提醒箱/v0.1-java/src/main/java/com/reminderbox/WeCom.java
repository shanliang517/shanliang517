package com.reminderbox;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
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

            LinkedHashMap<String, Object> markdown = new LinkedHashMap<String, Object>();
            markdown.put("content", content);
            LinkedHashMap<String, Object> payload = new LinkedHashMap<String, Object>();
            payload.put("msgtype", "markdown");
            payload.put("markdown", markdown);
            postJson(webhookUrl, payload);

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

    /**
     * 推送上周完成总结。每条记录取前三张图片，整周最多尝试九个图片位置，
     * 无效或超过 2 MB 的图片只跳过当前图片，不影响 markdown 和其他记录。
     */
    public boolean sendWeeklySummary(String webhookUrl, List<Map<String, Object>> records,
            LocalDate weekStart, LocalDate weekEnd) {
        if (webhookUrl == null || webhookUrl.trim().isEmpty()) {
            return false;
        }
        try {
            StringBuilder content = new StringBuilder();
            content.append("**📋 上周完成总结**\n");
            content.append("> <font color=\"comment\">")
                    .append(MONTH_DAY.format(weekStart)).append(" 至 ")
                    .append(MONTH_DAY.format(weekEnd)).append("</font>");

            ZoneId zone = ZoneId.systemDefault();
            for (Map<String, Object> record : records) {
                Long doneAtValue = Store.asLong(record.get("doneAt"));
                if (doneAtValue == null) {
                    continue;
                }
                ZonedDateTime doneAt = Instant.ofEpochMilli(doneAtValue.longValue()).atZone(zone);
                String text = trimmedText(record.get("text"), "图片记录");
                String tested = Boolean.TRUE.equals(record.get("tested")) ? "【已提测】" : "";
                content.append("\n> ").append(MONTH_DAY.format(doneAt))
                        .append(" 周").append(WEEKDAYS[doneAt.getDayOfWeek().getValue() - 1])
                        .append("：").append(text).append(tested);

                String note = trimmedText(record.get("doneNote"), "");
                if (!note.isEmpty()) {
                    content.append("\n> <font color=\"comment\">备注：")
                            .append(note).append("</font>");
                }
            }

            LinkedHashMap<String, Object> markdown = new LinkedHashMap<String, Object>();
            markdown.put("content", content.toString());
            LinkedHashMap<String, Object> payload = new LinkedHashMap<String, Object>();
            payload.put("msgtype", "markdown");
            payload.put("markdown", markdown);
            postJson(webhookUrl, payload);

            int imageSlots = 0;
            int sentImages = 0;
            for (Map<String, Object> record : records) {
                int recordSlots = 0;
                for (Object image : images(record)) {
                    if (recordSlots >= 3 || imageSlots >= 9) {
                        break;
                    }
                    recordSlots++;
                    imageSlots++;
                    if (sendImage(webhookUrl, image)) {
                        sentImages++;
                    }
                }
                if (imageSlots >= 9) {
                    break;
                }
            }
            log.info("已推送周总结：" + records.size() + " 条工作记录，" + sentImages + " 张图片");
            return true;
        } catch (Exception error) {
            log.error("周总结推送失败", error);
            return false;
        }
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
            return new String(input.readAllBytes(), StandardCharsets.UTF_8);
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
