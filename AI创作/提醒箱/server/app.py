#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""组装并启动提醒箱服务。

启动流程（按顺序）：
1. 如果 config.json 不存在，生成一份默认配置；
2. 读取配置，读回上次保存的提醒和推送记录；
3. 启动后台线程，开始定时检查到期提醒；
4. 启动本地 HTTP 服务，浏览器打开 http://127.0.0.1:端口 即可使用。

运行方式：
- 源码：在项目根目录执行 `python start.py`
- exe：双击项目根目录的 ReminderBox.exe，会自动打开浏览器
"""

import sys
import threading
import webbrowser

from .config import CONFIG_FILE, DEFAULT_CONFIG, load_config, save_json
from .http_server import make_server
from .logger import log
from .scheduler import start_worker
from .store import ReminderStore


def _pause_if_frozen():
    """双击 exe 出错时停一下，让用户看清提示再关窗口。

    直接运行源码时不需要暂停，否则会卡住命令行。
    """
    if getattr(sys, "frozen", False):
        try:
            input("按回车键退出…")
        except Exception:
            pass


def _open_browser_later(url):
    """exe 启动后稍等一下再打开浏览器，确保服务已经能响应请求。"""
    threading.Timer(1.0, lambda: webbrowser.open(url)).start()


def main():
    # ---------- 1. 配置 ----------
    if not CONFIG_FILE.exists():
        save_json(CONFIG_FILE, DEFAULT_CONFIG)
        log("已生成 config.json，填入 webhook_url 即可开启企微推送")
    config = load_config()

    # ---------- 2. 数据 ----------
    store = ReminderStore()
    store.load()

    # ---------- 3. 后台推送线程 ----------
    start_worker(store, config)

    # ---------- 4. 网页服务 ----------
    port = int(config.get("port", 8765))
    try:
        httpd = make_server(port, store, config)
    except OSError as error:
        # 最常见原因：已经有一个提醒箱在运行，或者端口被别的程序占用
        log("端口 {} 启动失败：{}".format(port, error))
        _pause_if_frozen()
        sys.exit(1)

    url = "http://127.0.0.1:{}".format(port)
    log("提醒箱已启动：{}".format(url))
    log(
        "企微推送：{}".format(
            "已配置" if (config.get("webhook_url") or "").strip() else "未配置（config.json → webhook_url）"
        )
    )

    # 双击 exe 时自动打开浏览器；直接跑源码（含开机自启）则不打开，避免弹窗打扰
    if getattr(sys, "frozen", False):
        _open_browser_later(url)

    try:
        httpd.serve_forever()  # 一直阻塞在这里处理请求，直到按 Ctrl+C 或关闭窗口
    except KeyboardInterrupt:
        log("已停止")


if __name__ == "__main__":
    main()
