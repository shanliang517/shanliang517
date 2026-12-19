#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""配置与路径工具。

这个文件只负责两件事，其它模块都从这里 import，避免每个文件各写一份路径：

1. 告诉程序「文件都放在哪」——
   源码运行时 ROOT 是项目根目录（提醒箱/）；
   打包成 exe 后 ROOT 是 exe 所在目录，页面资源在 PyInstaller 的临时解压目录里。
   config.json 和 data/ 始终放在 ROOT 下。
2. 提供读写 JSON 的小函数，以及读取配置的 load_config()。

目录结构（重构后）：
    提醒箱/
    ├── start.py            启动入口
    ├── server/             后端代码（本文件就在这）
    ├── web/                前端页面
    ├── scripts/            开机自启脚本
    ├── config.json         个人配置（含企微 webhook，不提交仓库）
    └── data/               运行数据（日志、同步下来的条目，不提交仓库）
"""

import json
import sys
from pathlib import Path

# 普通 python 运行时：项目根目录 = server/config.py 的上上级。
# 用 PyInstaller 打包成 exe 后，__file__ 位于临时解压目录，
# 所以页面等「资源文件」从 sys._MEIPASS 读取，
# 而 config.json 和 data/ 仍然放在 exe 旁边，方便用户查看、备份、迁移。
FROZEN = getattr(sys, "frozen", False)

if FROZEN:
    ROOT = Path(sys.executable).resolve().parent
    RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", ROOT))
else:
    ROOT = Path(__file__).resolve().parent.parent
    RESOURCE_DIR = ROOT

WEB_DIR = RESOURCE_DIR / "web"           # 前端页面：index.html / style.css / app.js
CONFIG_FILE = ROOT / "config.json"       # 用户配置（端口、企微 webhook）
DATA_DIR = ROOT / "data"                 # 运行数据目录（首次运行自动创建）
STORE_FILE = DATA_DIR / "store.json"    # 页面通过 /api/sync 同步上来的提醒条目
SENT_FILE = DATA_DIR / "sent.json"      # 已经推送过的记录，用来防止重复推送
LOG_FILE = DATA_DIR / "service.log"     # 服务日志

# 配置文件缺失或没写某一项时使用的默认值。
# 例如用户只填了 webhook_url，port 和 interval_seconds 会自动用这里的值。
DEFAULT_CONFIG = {
    "port": 8765,             # 本地网页服务端口，浏览器访问 http://127.0.0.1:8765
    "webhook_url": "",        # 企业微信群机器人地址，留空则不推送
    "interval_seconds": 15,   # 后台每隔多少秒检查一次到期提醒
    # 每周总结推送：默认每周二 09:30 把「上周完成/提测记录」推到企微。
    # weekday 用 1~7 表示周一到周日；enabled 改成 false 可关闭。
    "weekly_summary": {"enabled": True, "weekday": 2, "time": "09:30"},
}


def load_json(path, default):
    """读取 JSON 文件。

    文件不存在、没有权限、内容不是合法 JSON 时，都安静地返回 default，
    让服务仍能启动（对个人小工具来说，比直接崩溃更友好）。
    """
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def save_json(path, data):
    """把 data 写成 JSON 文件。

    先写进同目录的临时文件（.tmp），写成功后再替换正式文件。
    这样即使写到一半程序被关掉，原来的文件也不会变成半截的坏文件。
    """
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        # ensure_ascii=False：让中文按原样写入，方便用记事本直接查看
        json.dump(data, f, ensure_ascii=False)
    tmp.replace(path)


def load_config():
    """读取 config.json，并用默认值补全缺失的字段。"""
    user_config = load_json(CONFIG_FILE, {}) or {}
    # {**默认值, **用户配置}：同名字段以用户配置为准，没写的字段保留默认值
    return {**DEFAULT_CONFIG, **user_config}
