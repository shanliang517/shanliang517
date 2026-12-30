package com.reminderbox.web;

import com.reminderbox.core.Io;
import com.sun.net.httpserver.HttpExchange;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * 静态资源白名单。
 *
 * <p>只暴露页面真正需要的文件，路径固定在代码里，避免任意读取 classpath；
 * 资源打进 jar 后无需外置 web 目录。</p>
 */
public final class StaticAssets {
    private static final Map<String, Resource> FILES = new HashMap<String, Resource>();

    static {
        // 提醒页
        add("/", "web/index.html", "text/html; charset=utf-8");
        add("/index.html", "web/index.html", "text/html; charset=utf-8");
        add("/theme.css", "web/theme.css", "text/css; charset=utf-8");
        add("/style.css", "web/style.css", "text/css; charset=utf-8");
        add("/common.js", "web/common.js", "text/javascript; charset=utf-8");
        add("/app.js", "web/app.js", "text/javascript; charset=utf-8");
        add("/icon.svg", "web/icon.svg", "image/svg+xml");
        add("/bg.svg", "web/bg.svg", "image/svg+xml");
        add("/fonts/fusion-pixel-12px-latin.woff2",
                "web/fonts/fusion-pixel-12px-latin.woff2", "font/woff2");
        add("/fonts/fusion-pixel-12px-extra.woff2",
                "web/fonts/fusion-pixel-12px-extra.woff2", "font/woff2");

        // 周任务页
        add("/tasks", "web/tasks.html", "text/html; charset=utf-8");
        add("/tasks.html", "web/tasks.html", "text/html; charset=utf-8");
        add("/tasks.js", "web/tasks.js", "text/javascript; charset=utf-8");
        add("/tasks.css", "web/tasks.css", "text/css; charset=utf-8");
    }

    private static void add(String path, String classpathPath, String contentType) {
        FILES.put(path, new Resource(classpathPath, contentType));
    }

    /** 找到并写出资源；路径不在白名单时返回 false，由调用方返回 404。 */
    public boolean serve(HttpExchange exchange, String path) throws IOException {
        Resource resource = FILES.get(path);
        if (resource == null) {
            return false;
        }

        ClassLoader classLoader = StaticAssets.class.getClassLoader();
        try (InputStream input = classLoader.getResourceAsStream(resource.classpathPath)) {
            if (input == null) {
                throw new FileNotFoundException("classpath 中缺少 " + resource.classpathPath);
            }
            byte[] body = Io.readAll(input);
            exchange.getResponseHeaders().set("Content-Type", resource.contentType);
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream output = exchange.getResponseBody()) {
                output.write(body);
            }
        }
        return true;
    }

    /** 一个静态路径对应一个 classpath 资源和准确的 MIME 类型。 */
    private static final class Resource {
        private final String classpathPath;
        private final String contentType;

        private Resource(String classpathPath, String contentType) {
            this.classpathPath = classpathPath;
            this.contentType = contentType;
        }
    }
}
