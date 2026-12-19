package com.reminderbox;

import java.io.IOException;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZonedDateTime;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/**
 * 后台守护线程：每轮先处理到期提醒，再检查周总结。
 * 启动后立即检查一次，因此服务在设定时间之后启动时，也会在首轮补发应发的周总结。
 */
public final class Scheduler implements AutoCloseable {
    private final Store store;
    private final Config config;
    private final WeCom weCom;
    private final Log log;

    private volatile boolean running = true;
    private Thread worker;

    public Scheduler(Store store, Config config, WeCom weCom, Log log) {
        this.store = store;
        this.config = config;
        this.weCom = weCom;
        this.log = log;
    }

    public void start() {
        worker = new Thread(this::runLoop, "reminder-box-scheduler");
        worker.setDaemon(true);
        worker.start();
    }

    private void runLoop() {
        boolean missingWebhookWarned = false;
        while (running && !Thread.currentThread().isInterrupted()) {
            try {
                long nowMilliseconds = System.currentTimeMillis();
                List<Map<String, Object>> pending = store.dueItems(nowMilliseconds);
                String webhookUrl = config.webhookUrl();

                if (webhookUrl.isEmpty()) {
                    // 没有 webhook 时仍保存页面同步数据，但只在首次发现到期项时提醒配置一次。
                    if (!pending.isEmpty() && !missingWebhookWarned) {
                        log.info("有到期提醒，但 config.json 里还没填 webhook_url");
                        missingWebhookWarned = true;
                    }
                } else {
                    missingWebhookWarned = false;
                    for (Map<String, Object> item : pending) {
                        Long dueAt = Store.asLong(item.get("dueAt"));
                        if (dueAt == null) {
                            continue;
                        }
                        // 稍后提醒会改变 dueAt，形成新键，从而允许同一条目再次推送。
                        String key = String.valueOf(item.get("id")) + "@" + dueAt.longValue();
                        if (store.alreadySent(key)) {
                            continue;
                        }
                        if (weCom.sendItem(webhookUrl, item)) {
                            store.markSent(key);
                            // 企微群机器人有频率限制，成功推送之间稍作停顿。
                            TimeUnit.SECONDS.sleep(2);
                        }
                    }
                    maybeSendWeekly(webhookUrl);
                }
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                break;
            } catch (Exception error) {
                // 单次网络、数据或落盘错误不能终止线程，下一轮仍要继续检查。
                log.error("检查出错", error);
            }

            try {
                TimeUnit.SECONDS.sleep(config.intervalSeconds());
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                break;
            }
        }
    }

    /**
     * 到达配置的星期与时间后，统计上周一 00:00（含）到本周一 00:00（不含）的记录。
     * weekly@上周一日期 写入 sent.json，保证同一天多轮检查及服务重启都不重复发送。
     */
    private void maybeSendWeekly(String webhookUrl) throws IOException {
        if (!config.weeklyEnabled()) {
            return;
        }

        ZonedDateTime now = ZonedDateTime.now();
        if (now.getDayOfWeek().getValue() != config.weeklyWeekday()) {
            return;
        }
        LocalTime currentTime = now.toLocalTime();
        if (currentTime.isBefore(config.weeklyTime())) {
            return;
        }

        LocalDate today = now.toLocalDate();
        LocalDate thisMonday = today.minusDays(today.getDayOfWeek().getValue() - 1L);
        LocalDate lastMonday = thisMonday.minusDays(7L);
        LocalDate lastSunday = thisMonday.minusDays(1L);
        String key = "weekly@" + lastMonday.toString();
        if (store.alreadySent(key)) {
            return;
        }

        long start = thisMonday.atStartOfDay(now.getZone()).minusDays(7L).toInstant().toEpochMilli();
        long end = thisMonday.atStartOfDay(now.getZone()).toInstant().toEpochMilli();
        List<Map<String, Object>> records = store.recordsBetween(start, end);
        if (records.isEmpty()) {
            // 无记录也标记已处理，避免每 15 秒写一次相同日志；补录后可手动移除该键再发。
            store.markSent(key);
            log.info("上周没有工作记录，跳过周总结推送");
            return;
        }

        if (weCom.sendWeeklySummary(webhookUrl, records, lastMonday, lastSunday)) {
            store.markSent(key);
        }
    }

    @Override
    public void close() {
        running = false;
        if (worker != null) {
            worker.interrupt();
        }
    }
}
