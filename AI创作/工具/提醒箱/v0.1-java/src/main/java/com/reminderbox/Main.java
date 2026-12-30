package com.reminderbox;

import com.reminderbox.config.Config;
import com.reminderbox.core.Log;
import com.reminderbox.job.Scheduler;
import com.reminderbox.push.WeCom;
import com.reminderbox.store.Store;
import com.reminderbox.web.HttpApi;

import java.awt.Desktop;
import java.awt.GraphicsEnvironment;
import java.net.URI;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.concurrent.CountDownLatch;

/** 提醒箱 Java 版启动入口，负责组装配置、仓库、HTTP 服务和后台调度。 */
public final class Main {
    private Main() {
    }

    public static void main(String[] args) {
        boolean openBrowser = true;
        for (String argument : args) {
            if ("--no-browser".equals(argument)) {
                openBrowser = false;
            } else {
                System.err.println("未知参数：" + argument);
                System.err.println("用法：java -jar build/ReminderBox.jar [--no-browser]");
                return;
            }
        }

        // 配置与运行数据放在启动目录，而不是 build/classes 或 jar 内部，方便备份迁移。
        Path root = Paths.get("").toAbsolutePath().normalize();
        Log log = new Log(root.resolve("data").resolve("service.log"));
        try {
            boolean firstRun = !java.nio.file.Files.exists(root.resolve("config.json"));
            Config config = Config.load(root, log);
            if (firstRun) {
                log.info("已生成 config.json，填入 webhook_url 即可开启企微推送");
            }

            Store store = new Store(config.storeFile(), config.sentFile(), config.tasksFile(), log);
            store.load();

            HttpApi httpApi = new HttpApi(config.port(), store, config, log);
            try {
                httpApi.start();
            } catch (Exception startError) {
                log.error("HTTP 服务启动失败（端口可能被占用）", startError);
                System.exit(1);
                return;
            }

            Scheduler scheduler = new Scheduler(store, config, new WeCom(log), log);
            scheduler.start();
            String url = "http://127.0.0.1:" + config.port();
            log.info("提醒箱已启动：" + url);
            log.info("企微推送：" + (config.webhookConfigured()
                    ? "已配置" : "未配置（config.json → webhook_url）"));

            if (openBrowser) {
                openBrowserLater(url, log);
            }

            Runtime.getRuntime().addShutdownHook(new Thread(() -> {
                scheduler.close();
                httpApi.close();
                log.info("已停止");
            }, "reminder-box-shutdown"));

            // HttpServer.start() 不会阻塞；主线程在此等待，直到 Ctrl+C 或进程收到终止信号。
            new CountDownLatch(1).await();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } catch (Exception fatal) {
            log.error("提醒箱启动失败", fatal);
            System.exit(1);
        }
    }

    /** 延迟一秒打开浏览器，给 HTTP 监听线程一点就绪时间。 */
    private static void openBrowserLater(String url, Log log) {
        Thread opener = new Thread(() -> {
            try {
                Thread.sleep(1000L);
                openBrowser(url);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            } catch (Exception error) {
                log.error("无法自动打开浏览器，请手动访问 " + url, error);
            }
        }, "reminder-box-browser");
        opener.setDaemon(true);
        opener.start();
    }

    /** 优先使用 Java Desktop；不支持时调用 Windows、macOS 或 Linux 的系统 opener。 */
    private static void openBrowser(String url) throws Exception {
        if (!GraphicsEnvironment.isHeadless() && Desktop.isDesktopSupported()) {
            Desktop desktop = Desktop.getDesktop();
            if (desktop.isSupported(Desktop.Action.BROWSE)) {
                desktop.browse(new URI(url));
                return;
            }
        }

        String os = System.getProperty("os.name", "").toLowerCase();
        ProcessBuilder builder;
        if (os.contains("win")) {
            builder = new ProcessBuilder("rundll32", "url.dll,FileProtocolHandler", url);
        } else if (os.contains("mac")) {
            builder = new ProcessBuilder("open", url);
        } else {
            builder = new ProcessBuilder("xdg-open", url);
        }
        // Java 9 才有 ProcessBuilder.Redirect.DISCARD。
        // 这里不重定向子进程输出，保持 Java 8 兼容；系统 opener 通常不会持续输出。
        builder.start();
    }
}
