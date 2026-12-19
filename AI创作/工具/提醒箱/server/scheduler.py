#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""后台定时检查线程。

浏览器页面关掉后，到点提醒就没人弹窗了。这个线程在本地服务里常驻，
每 interval_seconds 秒（默认 15 秒）检查一次，把到点的条目推到企业微信。
"""

import threading
import time
from datetime import datetime, timedelta

from .logger import log
from .wecom import send_item, send_weekly_summary


def start_worker(store, config):
    """创建并启动后台线程，返回线程对象（daemon 线程会随主程序一起退出）。"""
    thread = threading.Thread(target=_check_loop, args=(store, config), daemon=True)
    thread.start()
    return thread


def _local_ms(day):
    """把某个日期（date 对象）的 00:00 转成本地毫秒时间戳。"""
    return int(time.mktime(day.timetuple()) * 1000)


def _maybe_send_weekly(store, config, webhook_url):
    """到周二设定时间时，把「上周完成记录」推送到企微。

    去重方式：用 "weekly@上周一日期" 作为 key 写进 sent.json，
    所以同一天内检查多次也只会推一次；服务重启后依然有效。
    """
    if not webhook_url:
        return
    settings = config.get("weekly_summary") or {}
    if not settings.get("enabled", True):
        return

    now = datetime.now()
    if now.isoweekday() != int(settings.get("weekday", 2)):
        return

    # 只在设定时间之后触发；配合 15 秒一轮的检查，误差不超过一轮
    hour, minute = str(settings.get("time", "09:30")).split(":")
    if (now.hour, now.minute) < (int(hour), int(minute)):
        return

    # 上周一 ~ 本周一 00:00 就是「上周」的完整范围
    this_monday = (now - timedelta(days=now.isoweekday() - 1)).date()
    last_monday = this_monday - timedelta(days=7)
    last_sunday = this_monday - timedelta(days=1)

    key = "weekly@{}".format(last_monday.isoformat())
    if store.already_sent(key):
        return

    records = store.records_between(_local_ms(last_monday), _local_ms(this_monday))
    if not records:
        # 没有记录也标记已处理，避免每 15 秒重复判断；当天晚些时候补记的可手动复制
        store.mark_sent(key)
        log("上周没有完成记录，跳过周总结推送")
        return

    if send_weekly_summary(webhook_url, records, last_monday, last_sunday):
        store.mark_sent(key)


def _check_loop(store, config):
    """线程主循环：检查 → 推送 → 等待，永远不会主动退出。"""
    missing_webhook_warned = False

    while True:
        try:
            now_ms = int(time.time() * 1000)
            pending = store.due_items(now_ms)
            webhook_url = (config.get("webhook_url") or "").strip()

            if not webhook_url:
                # 没配置 webhook 时只提示一次，避免每 15 秒刷一行日志
                if pending and not missing_webhook_warned:
                    log("有到期提醒，但 config.json 里还没填 webhook_url")
                    missing_webhook_warned = True
            else:
                missing_webhook_warned = False
                for item in pending:
                    # 同一个条目、同一个到期时间只推一次；
                    # 用户如果点了「稍后提醒」，dueAt 变了就会生成新的 key，可以再次推送。
                    key = "{}@{}".format(item.get("id"), int(item["dueAt"]))
                    if store.already_sent(key):
                        continue
                    if send_item(webhook_url, item):
                        store.mark_sent(key)
                        time.sleep(2)  # 群机器人限 20 条/分钟，推送之间稍作停顿

                # 除到点提醒外，同一轮里顺便检查要不要发周总结（默认周二 09:30）
                _maybe_send_weekly(store, config, webhook_url)
        except Exception as error:
            # 单次检查失败不能让线程退出，否则以后都不会再推送了
            log("检查出错：", error)

        time.sleep(max(5, int(config.get("interval_seconds", 15))))
