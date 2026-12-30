package com.reminderbox.job;

import com.reminderbox.config.Config;
import com.reminderbox.core.Log;
import com.reminderbox.push.WeCom;
import com.reminderbox.store.Store;
import com.reminderbox.store.Task;

import java.io.IOException;
import java.time.LocalDate;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/**
 * 后台守护线程：每轮先处理到期提醒，再检查每日提醒和周任务汇总。
 * 启动后立即检查一次，因此服务在设定时间之后启动时，也会在首轮补发应发的推送。
 */
public final class Scheduler implements AutoCloseable {
    private static final DateTimeFormatter MONTH_DAY = DateTimeFormatter.ofPattern("MM-dd");
    private static final String[] WEEKDAYS = {"一", "二", "三", "四", "五", "六", "日"};

    private final Store store;
    private final Config config;
    private final WeCom weCom;
    private final Log log;
    /** 记录「上周无任务」日志的日期，避免同一天每轮检查重复写日志。 */
    private String lastEmptyWeeklyLog = "";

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
                    ZonedDateTime now = ZonedDateTime.now();
                    maybeSendDaily(now, webhookUrl);
                    maybeSendWeekly(now, webhookUrl);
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
     * 每日提醒：周一至周六（可配置）到达 08:30 后，推送「填写今日任务」并附周任务页面地址。
     * 使用 daily@yyyy-MM-dd 去重，同一天多轮检查或服务重启都不会重复发送；
     * 没配置 webhook 时直接跳过，也不写去重键。
     *
     * <p>包级可见并接收 now 参数，便于用固定时间做单元测试。</p>
     */
    boolean maybeSendDaily(ZonedDateTime now, String webhookUrl) throws IOException {
        if (!config.dailyEnabled() || webhookUrl == null || webhookUrl.trim().isEmpty()) {
            return false;
        }
        int weekday = now.getDayOfWeek().getValue();
        if (!config.dailyWeekdays().contains(Integer.valueOf(weekday))) {
            return false;
        }
        if (now.toLocalTime().isBefore(config.dailyTime())) {
            return false;
        }

        String key = "daily@" + now.toLocalDate().toString();
        if (store.alreadySent(key)) {
            return false;
        }

        int unarchived = store.unarchivedTaskCount();
        String tasksUrl = "http://127.0.0.1:" + config.port() + "/tasks";
        StringBuilder content = new StringBuilder();
        content.append("**📋 周任务**\n");
        content.append("> <font color=\"comment\">")
                .append(MONTH_DAY.format(now)).append(" 周").append(WEEKDAYS[weekday - 1])
                .append("</font>");
        content.append("\n> 记得填写今日任务");
        content.append("\n> [打开周任务页面](").append(tasksUrl).append(")");
        if (unarchived > 0) {
            content.append("\n> <font color=\"comment\">还有 ").append(unarchived)
                    .append(" 项任务未归档</font>");
        }

        if (weCom.sendMarkdown(webhookUrl, content.toString())) {
            store.markSent(key);
            log.info("已推送今日任务提醒：" + now.toLocalDate() + "，未归档任务 " + unarchived + " 项");
            return true;
        }
        return false;
    }

    /**
     * 到达配置的星期与时间后，统计上周一 00:00（含）到本周一 00:00（不含）内 testedAt 的任务。
     * weekly@上周一日期 写入 sent.json，保证同一天多轮检查及服务重启都不重复发送。
     *
     * <p>包级可见并接收 now 参数，便于用固定时间做单元测试。</p>
     */
    boolean maybeSendWeekly(ZonedDateTime now, String webhookUrl) throws IOException {
        if (!config.weeklyEnabled() || webhookUrl == null || webhookUrl.trim().isEmpty()) {
            return false;
        }
        if (now.getDayOfWeek().getValue() != config.weeklyWeekday()) {
            return false;
        }
        if (now.toLocalTime().isBefore(config.weeklyTime())) {
            return false;
        }

        LocalDate today = now.toLocalDate();
        LocalDate thisMonday = today.minusDays(today.getDayOfWeek().getValue() - 1L);
        LocalDate lastMonday = thisMonday.minusDays(7L);
        LocalDate lastSunday = thisMonday.minusDays(1L);
        String key = "weekly@" + lastMonday.toString();
        if (store.alreadySent(key)) {
            return false;
        }

        long start = thisMonday.minusDays(7L).atStartOfDay(now.getZone()).toInstant().toEpochMilli();
        long end = thisMonday.atStartOfDay(now.getZone()).toInstant().toEpochMilli();
        List<Task> tasks = store.tasksBetween(start, end);
        if (tasks.isEmpty()) {
            // 不写去重键：用户可能在周二补录上周任务，补录后仍应能推送。
            // 同一天只在第一次检查时写日志，避免每 15 秒刷屏。
            if (!today.toString().equals(lastEmptyWeeklyLog)) {
                lastEmptyWeeklyLog = today.toString();
                log.info("上周没有已提测任务，跳过周任务汇总推送");
            }
            return false;
        }

        if (weCom.sendTaskWeeklySummary(webhookUrl, tasks, lastMonday, lastSunday)) {
            store.markSent(key);
            return true;
        }
        return false;
    }

    @Override
    public void close() {
        running = false;
        if (worker != null) {
            worker.interrupt();
        }
    }
}
