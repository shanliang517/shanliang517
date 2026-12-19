package com.reminderbox;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 只监听 127.0.0.1 的本地网页与同步 API。
 * 静态文件使用固定白名单，并统一从 classpath 读取，打包 jar 后无需外置 web 目录。
 */
public final class HttpApi implements AutoCloseable {
    private static final Map<String, StaticResource> STATIC_FILES = new HashMap<String, StaticResource>();

    static {
        STATIC_FILES.put("/", new StaticResource("web/index.html", "text/html; charset=utf-8"));
        STATIC_FILES.put("/index.html", new StaticResource("web/index.html", "text/html; charset=utf-8"));
        STATIC_FILES.put("/style.css", new StaticResource("web/style.css", "text/css; charset=utf-8"));
        STATIC_FILES.put("/app.js", new StaticResource("web/app.js", "text/javascript; charset=utf-8"));
        STATIC_FILES.put("/icon.svg", new StaticResource("web/icon.svg", "image/svg+xml"));
        // 周任务独立页面：与提醒页共用 style.css，额外的布局在 tasks.css 里。
        STATIC_FILES.put("/tasks", new StaticResource("web/tasks.html", "text/html; charset=utf-8"));
        STATIC_FILES.put("/tasks.html", new StaticResource("web/tasks.html", "text/html; charset=utf-8"));
        STATIC_FILES.put("/tasks.js", new StaticResource("web/tasks.js", "text/javascript; charset=utf-8"));
        STATIC_FILES.put("/tasks.css", new StaticResource("web/tasks.css", "text/css; charset=utf-8"));
    }

    private final int port;
    private final Store store;
    private final Config config;
    private final Log log;
    private HttpServer server;
    private ExecutorService executor;

    public HttpApi(int port, Store store, Config config, Log log) {
        this.port = port;
        this.store = store;
        this.config = config;
        this.log = log;
    }

    /** 显式绑定回环地址，绝不会把提醒数据暴露到局域网。 */
    public void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
        executor = Executors.newCachedThreadPool(runnable -> {
            Thread thread = new Thread(runnable, "reminder-box-http");
            thread.setDaemon(true);
            return thread;
        });
        server.setExecutor(executor);
        server.createContext("/", this::handle);
        server.start();
    }

    private void handle(HttpExchange exchange) throws IOException {
        addCommonHeaders(exchange);
        try {
            String method = exchange.getRequestMethod();
            String path = exchange.getRequestURI().getPath();
            if ("OPTIONS".equals(method)) {
                // 跨域预检没有响应体；204 时使用 -1 明确告知 HttpServer。
                exchange.sendResponseHeaders(204, -1);
                exchange.close();
                return;
            }
            if ("GET".equals(method)) {
                handleGet(exchange, path);
                return;
            }
            if ("POST".equals(method)) {
                handlePost(exchange, path);
                return;
            }
            exchange.getResponseHeaders().set("Allow", "GET, POST, OPTIONS");
            sendJson(exchange, 405, errorBody("不支持的请求方法"));
        } catch (IOException networkOrFileError) {
            // 响应写出失败时连接通常已经断开，不再尝试发送第二个响应。
            log.error("HTTP 请求处理失败", networkOrFileError);
        } catch (Exception unexpected) {
            log.error("HTTP 请求出现未处理异常", unexpected);
            try {
                sendJson(exchange, 500, errorBody("服务器内部错误"));
            } catch (Exception ignored) {
                exchange.close();
            }
        }
    }

    private void handleGet(HttpExchange exchange, String path) throws IOException {
        if ("/api/health".equals(path)) {
            LinkedHashMap<String, Object> response = new LinkedHashMap<String, Object>();
            response.put("ok", Boolean.TRUE);
            response.put("webhook", Boolean.valueOf(config.webhookConfigured()));
            response.put("count", Long.valueOf(store.count()));
            response.put("taskCount", Long.valueOf(store.taskCount()));
            sendJson(exchange, 200, response);
            return;
        }

        if ("/api/tasks".equals(path)) {
            LinkedHashMap<String, Object> response = new LinkedHashMap<String, Object>();
            response.put("tasks", store.tasks());
            sendJson(exchange, 200, response);
            return;
        }

        StaticResource resource = STATIC_FILES.get(path);
        if (resource == null) {
            sendJson(exchange, 404, errorBody("页面不存在"));
            return;
        }
        serveStatic(exchange, resource);
    }

    private void handlePost(HttpExchange exchange, String path) throws IOException {
        if ("/api/tasks".equals(path)) {
            handlePostTasks(exchange);
            return;
        }
        if (!"/api/sync".equals(path)) {
            sendJson(exchange, 404, errorBody("接口不存在"));
            return;
        }

        final List<Map<String, Object>> incomingItems;
        final List<Map<String, Object>> incomingRecords;
        try {
            byte[] requestBytes = Io.readAll(exchange.getRequestBody());
            String requestText = new String(requestBytes, StandardCharsets.UTF_8);
            Object parsed = Json.parse(requestText);
            if (!(parsed instanceof Map<?, ?>)) {
                throw new IllegalArgumentException("请求顶层必须是对象");
            }
            Map<?, ?> payload = (Map<?, ?>) parsed;

            // 与 Python 封存版兼容：items 缺省或 null 视为空数组。
            Object itemValue = payload.get("items");
            incomingItems = readEntries(itemValue == null ? Collections.emptyList() : itemValue, "items");

            // records 缺省或 null 时传 null 给 Store，表示保留已有工作记录。
            Object recordValue = payload.get("records");
            incomingRecords = recordValue == null ? null : readEntries(recordValue, "records");
        } catch (RuntimeException invalidRequest) {
            sendJson(exchange, 400, errorBody("请求格式不对"));
            return;
        }

        try {
            store.replaceItems(incomingItems, incomingRecords);
        } catch (IOException saveError) {
            log.error("同步数据保存失败", saveError);
            sendJson(exchange, 500, errorBody("同步数据保存失败"));
            return;
        }

        LinkedHashMap<String, Object> response = new LinkedHashMap<String, Object>();
        response.put("ok", Boolean.TRUE);
        response.put("count", Long.valueOf(incomingItems.size()));
        sendJson(exchange, 200, response);
    }

    /**
     * 全量替换周任务：请求体必须是 {"tasks":[对象...]}。
     * 缺 tasks 字段、元素不是对象、缺少 id 等结构问题都返回 400，避免坏数据写进 tasks.json。
     */
    private void handlePostTasks(HttpExchange exchange) throws IOException {
        final List<Map<String, Object>> incomingTasks;
        try {
            byte[] requestBytes = Io.readAll(exchange.getRequestBody());
            Object parsed = Json.parse(new String(requestBytes, StandardCharsets.UTF_8));
            if (!(parsed instanceof Map<?, ?>)) {
                throw new IllegalArgumentException("请求顶层必须是对象");
            }
            incomingTasks = readEntries(((Map<?, ?>) parsed).get("tasks"), "tasks");
            for (Map<String, Object> task : incomingTasks) {
                validateTask(task);
            }
        } catch (RuntimeException invalidRequest) {
            sendJson(exchange, 400, errorBody("请求格式不对"));
            return;
        }

        try {
            store.replaceTasks(incomingTasks);
        } catch (IOException saveError) {
            log.error("任务数据保存失败", saveError);
            sendJson(exchange, 500, errorBody("任务数据保存失败"));
            return;
        }

        LinkedHashMap<String, Object> response = new LinkedHashMap<String, Object>();
        response.put("ok", Boolean.TRUE);
        response.put("taskCount", Long.valueOf(incomingTasks.size()));
        sendJson(exchange, 200, response);
    }

    /** 任务最小结构校验：id 必须是非空字符串，status/testedAt 若存在则类型必须正确。 */
    private static void validateTask(Map<String, Object> task) {
        Object id = task.get("id");
        if (!(id instanceof String) || ((String) id).trim().isEmpty()) {
            throw new IllegalArgumentException("任务缺少 id");
        }
        Object status = task.get("status");
        if (status != null && !(status instanceof String)) {
            throw new IllegalArgumentException("status 必须是字符串");
        }
        Object testedAt = task.get("testedAt");
        if (testedAt != null && !(testedAt instanceof Number)) {
            throw new IllegalArgumentException("testedAt 必须是数字或 null");
        }
    }

    /** 校验数组中的每个元素都是对象，防止非法数据在后台调度时才暴露。 */
    private static List<Map<String, Object>> readEntries(Object value, String fieldName) {
        if (!(value instanceof List<?>)) {
            throw new IllegalArgumentException(fieldName + " 不是数组");
        }
        List<Map<String, Object>> result = new ArrayList<Map<String, Object>>();
        for (Object element : (List<?>) value) {
            if (!(element instanceof Map<?, ?>)) {
                throw new IllegalArgumentException(fieldName + " 的元素必须是对象");
            }
            LinkedHashMap<String, Object> copy = new LinkedHashMap<String, Object>();
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) element).entrySet()) {
                if (!(entry.getKey() instanceof String)) {
                    throw new IllegalArgumentException(fieldName + " 的对象键必须是字符串");
                }
                copy.put((String) entry.getKey(), entry.getValue());
            }
            result.add(copy);
        }
        return result;
    }

    private void serveStatic(HttpExchange exchange, StaticResource resource) throws IOException {
        ClassLoader classLoader = HttpApi.class.getClassLoader();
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
    }

    private static void addCommonHeaders(HttpExchange exchange) {
        // 页面与 API 都禁止缓存；CORS 让其他本地端口或调试工具也能访问接口。
        exchange.getResponseHeaders().set("Access-Control-Allow-Origin", "*");
        exchange.getResponseHeaders().set("Access-Control-Allow-Headers", "Content-Type");
        exchange.getResponseHeaders().set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        exchange.getResponseHeaders().set("Cache-Control", "no-store");
    }

    private static void sendJson(HttpExchange exchange, int status, Object body) throws IOException {
        byte[] bytes = Json.stringify(body).getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream output = exchange.getResponseBody()) {
            output.write(bytes);
        }
    }

    private static Map<String, Object> errorBody(String message) {
        LinkedHashMap<String, Object> body = new LinkedHashMap<String, Object>();
        body.put("error", message);
        return body;
    }

    @Override
    public void close() {
        if (server != null) {
            server.stop(0);
        }
        if (executor != null) {
            executor.shutdownNow();
        }
    }

    /** 一个静态路径对应一个 classpath 资源和准确的 MIME 类型。 */
    private static final class StaticResource {
        private final String classpathPath;
        private final String contentType;

        private StaticResource(String classpathPath, String contentType) {
            this.classpathPath = classpathPath;
            this.contentType = contentType;
        }
    }
}
