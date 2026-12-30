package com.reminderbox.core;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;

/**
 * 同时写控制台和 data/service.log 的轻量日志。
 * 超过 1 MB 时只保留一个 service.log.1，防止个人小工具的日志无限增长。
 */
public final class Log {
    private static final long MAX_LOG_BYTES = 1024L * 1024L;
    private static final DateTimeFormatter TIME_FORMAT = DateTimeFormatter.ofPattern("HH:mm:ss");

    private final Path file;

    public Log(Path file) {
        this.file = file;
    }

    /** 写一行普通运行日志；文件不可写时仍保留控制台输出，不影响主流程。 */
    public synchronized void info(String message) {
        String line = LocalTime.now().format(TIME_FORMAT) + " " + message;
        System.out.println(line);
        try {
            Path parent = file.getParent();
            if (parent != null) {
                Files.createDirectories(parent);
            }
            rotateIfNecessary();
            Files.write(file, (line + System.lineSeparator()).getBytes(StandardCharsets.UTF_8),
                    StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (Exception ignored) {
            // 无控制台启动方式也尽量不让日志故障导致提醒服务退出。
        }
    }

    /** 统一异常日志格式，不输出 webhook 等敏感配置。 */
    public void error(String message, Throwable error) {
        info(message + "：" + error.toString());
    }

    private void rotateIfNecessary() throws IOException {
        if (!Files.exists(file) || Files.size(file) <= MAX_LOG_BYTES) {
            return;
        }
        Path backup = file.resolveSibling(file.getFileName().toString() + ".1");
        Files.move(file, backup, StandardCopyOption.REPLACE_EXISTING);
    }
}
