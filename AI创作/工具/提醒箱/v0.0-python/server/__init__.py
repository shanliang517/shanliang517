# -*- coding: utf-8 -*-
"""提醒箱的本地服务包。

这个文件夹里放的都是 Python 后端代码：
    config.py       —— 路径和配置（config.json 怎么读、文件放在哪）
    logger.py       —— 打日志（控制台 + data/service.log）
    store.py        —— 提醒条目的内存缓存和 JSON 落盘
    wecom.py        —— 企业微信群机器人推送
    scheduler.py    —— 后台线程，定时检查有没有到点的提醒
    http_server.py  —— 本地网页服务，托管页面并提供 /api/health、/api/sync
    app.py          —— 把上面这些模块组装起来并启动

启动入口在项目根目录的 start.py，直接 `python start.py` 即可。
"""
