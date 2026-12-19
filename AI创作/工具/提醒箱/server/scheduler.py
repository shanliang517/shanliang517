#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""后台定时检查线程。

浏览器页面关掉后，到点提醒就没人弹窗了。这个线程在本地服务里常驻，
每 interval_seconds 秒（默认 15 秒）检查一次，把到点的条目推到企业微信。
"""

import threading
import time

from .logger import log
from .wecom import send_item


def start_worker(store, config):
    """创建并启动后台线程，返回线程对象（daemon 线程会随主程序一起退出）。"""
    thread = threading.Thread(target=_check_loop, args=(store, config), daemon=True)
    thread.start()
    return thread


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
        except Exception as error:
            # 单次检查失败不能让线程退出，否则以后都不会再推送了
            log("检查出错：", error)

        time.sleep(max(5, int(config.get("interval_seconds", 15))))
