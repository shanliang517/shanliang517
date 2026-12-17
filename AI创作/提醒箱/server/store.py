#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""提醒数据仓库。

页面（浏览器）负责把提醒存进 IndexedDB；但页面一关，浏览器里的数据就没人检查了。
所以页面会通过 POST /api/sync 把「未完成且设了时间」的条目同步一份到这里，
由后台线程继续盯着，到点推送到企业微信。

这个类同时被两个地方使用：
- http_server.py：收到同步请求时写入；
- scheduler.py：后台线程读取到期条目、记录哪些已经推送过。
两个线程都会读写同一份数据，所以所有操作都加了锁（threading.Lock）。
"""

import threading
import time

from .config import SENT_FILE, STORE_FILE, load_json, save_json


class ReminderStore:
    """内存中的提醒列表 + 已推送记录，并负责把它们落盘到 data/ 目录。"""

    def __init__(self):
        self._lock = threading.Lock()
        self.items = []   # 当前所有条目：每项是 dict，含 id/text/dueAt/done/images
        self.sent = {}    # 已推送记录：键是 "条目id@到期时间"，值是推送时的秒级时间戳

    def load(self):
        """服务启动时，把上次的条目和推送记录从磁盘读回内存。"""
        stored = load_json(STORE_FILE, {}) or {}
        self.items = stored.get("items") or []
        self.sent = load_json(SENT_FILE, {}) or {}

    def replace_items(self, new_items):
        """用页面刚同步上来的列表整体替换内存数据，并写入 store.json。

        为什么用「整体替换」而不是「逐条合并」？
        因为页面里的数据才是准的（用户可能在页面里删了、改了、完成了），
        服务端只做「影子副本」，整体覆盖最不容易出现两边不一致。
        """
        with self._lock:
            self.items[:] = new_items  # 原地修改，保证其它地方持有的列表引用仍然有效
            save_json(STORE_FILE, {"items": self.items, "updatedAt": int(time.time())})

    def count(self):
        """当前条目数量，用于 /api/health 给页面显示状态。"""
        with self._lock:
            return len(self.items)

    def due_items(self, now_ms):
        """取出「未完成 + 已到点」的条目副本。

        返回副本（dict(i)）而不是原对象，避免后台线程在推送时，
        HTTP 线程正好把整个列表替换掉，导致遍历出错。
        """
        with self._lock:
            return [
                dict(item)
                for item in self.items
                if not item.get("done") and item.get("dueAt") and item["dueAt"] <= now_ms
            ]

    def already_sent(self, key):
        """这个条目在这个时间点是否已经推送过（防重复推送）。"""
        with self._lock:
            return key in self.sent

    def mark_sent(self, key):
        """记下已推送，并立即写盘，防止重启后又推一遍。"""
        with self._lock:
            self.sent[key] = int(time.time())
            save_json(SENT_FILE, self.sent)
