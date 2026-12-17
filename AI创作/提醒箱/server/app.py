#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""组装并启动提醒箱服务。

启动流程（按顺序）：
1. 如果 config.json 不存在，生成一份默认配置；
2. 读取配置，读回上次保存的提醒和推送记录；
3. 启动后台线程，开始定时检查到期提醒；
4. 启动本地 HTTP 服务，浏览器打开 http://127.0.0.1:端口 即可使用。

单独运行这个文件也可以：`python -m server.app`；
但更推荐在项目根目录 `python start.py`。
"""

import os
import sys

from .config import CONFIG_FILE, DEFAULT_CONFIG, load_config, save_json
from .http_server import make_server
from .logger import log
from .scheduler import start_worker
from .store import ReminderStore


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
    # 默认只监听本机 127.0.0.1；放进 Docker 时通过环境变量改成 0.0.0.0，
    # 否则容器外（也就是 Windows 浏览器）访问不到。
    host = os.environ.get("REMINDER_BOX_HOST", "127.0.0.1")
    # 端口优先用环境变量，其次才是 config.json，方便 Docker 里固定映射端口
    port = int(os.environ.get("REMINDER_BOX_PORT") or config.get("port", 8765))
    try:
        httpd = make_server(host, port, store, config)
    except OSError as error:
        # 最常见原因：已经有一个提醒箱在运行，或者端口被别的程序占用
        log("端口 {} 启动失败：{}".format(port, error))
        sys.exit(1)

    log("提醒箱已启动：http://127.0.0.1:{}".format(port))
    log(
        "企微推送：{}".format(
            "已配置" if (config.get("webhook_url") or "").strip() else "未配置（config.json → webhook_url）"
        )
    )

    try:
        httpd.serve_forever()  # 一直阻塞在这里处理请求，直到按 Ctrl+C
    except KeyboardInterrupt:
        log("已停止")


if __name__ == "__main__":
    main()
