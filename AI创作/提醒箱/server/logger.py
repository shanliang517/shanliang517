#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""日志工具。

为什么日志要写两份？
- 直接用 `python start.py` 启动时，控制台能看到输出，便于排查问题；
- 开机自启用的是 pythonw.exe，没有控制台窗口，stdout 可能是 None，
  这时只能靠 data/service.log 回溯「昨晚到底推送了没有」。
"""

import sys
import time

from .config import DATA_DIR, LOG_FILE

# 日志文件超过 1MB 就轮转：旧文件改名 service.log.1，新日志重新写 service.log。
# 这样文件不会无限变大，也不用自己定期清理。
MAX_LOG_BYTES = 1024 * 1024


def log(*args):
    """打印一行日志，例如：log("已推送：", text[:30])。

    *args 表示可以传任意多个参数，会用空格拼成一行，和 print() 一样方便。
    """
    line = time.strftime("%H:%M:%S") + " " + " ".join(str(a) for a in args)

    # 有控制台才 print；pythonw 下 sys.stdout 可能是 None
    if sys.stdout is not None:
        print(line, flush=True)

    # 写文件失败（例如目录被占用、磁盘满）不应该影响主流程，所以整体 try 住
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        if LOG_FILE.exists() and LOG_FILE.stat().st_size > MAX_LOG_BYTES:
            LOG_FILE.replace(LOG_FILE.with_name(LOG_FILE.name + ".1"))
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass
