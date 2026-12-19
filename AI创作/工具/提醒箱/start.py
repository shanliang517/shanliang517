#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""提醒箱启动入口。

用法（在「提醒箱」目录下打开命令行）：
    python start.py

然后浏览器打开：
    http://127.0.0.1:8765

想让它开机自动运行，见 scripts/autostart_windows.py 开头的说明。
"""

from server.app import main

if __name__ == "__main__":
    main()
