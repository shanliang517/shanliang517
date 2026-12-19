#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本地 HTTP 服务：给浏览器提供页面，并提供两个小接口。

只监听 127.0.0.1，也就是只有本机能访问，不会把提醒暴露到局域网。

页面和接口：
    GET  /              → web/index.html（提醒箱页面）
    GET  /style.css     → web/style.css
    GET  /app.js        → web/app.js
    GET  /icon.svg      → web/icon.svg（页面和标签页图标）
    GET  /api/health    → {"ok": true, "webhook": true/false, "count": 条目数}
                          页面用它显示「已连接本地服务」以及有没有配置企微
    POST /api/sync      → 页面把未完成、有时间的提醒同步上来，服务端保存并准备推送
"""

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .config import WEB_DIR

# 页面只由这几个文件组成。明确列出白名单，
# 比「任何路径都去 web 目录里读文件」更安全，也更容易看懂。
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/icon.svg": ("icon.svg", "image/svg+xml"),
}


class ReminderHTTPServer(ThreadingHTTPServer):
    """提醒箱使用的 HTTP 服务，只改了一个地方：端口复用。

    Linux/macOS 下保留 allow_reuse_address，重启服务时可以立刻重新绑定；
    Windows 下必须关闭：SO_REUSEADDR 在 Windows 上会允许**两个进程同时监听
    同一个端口**，结果就是旧进程和新进程抢请求，页面时好时坏
    （例如图标 404，但刷新几次又正常）。

    关掉之后，端口被占用时会直接抛 OSError，程序启动失败并写进日志，
    比悄悄起两个实例容易排查得多。
    """

    allow_reuse_address = os.name != "nt"


def make_server(port, store, config):
    """创建 HTTP 服务对象。

    Handler 类定义在函数内部，这样可以「闭包」使用外面的 store 和 config，
    不用把它们做成全局变量，阅读时也更容易知道数据从哪里来。
    """

    class Handler(BaseHTTPRequestHandler):
        server_version = "ReminderBox"

        # BaseHTTPRequestHandler 默认会把每个请求打印到控制台，
        # 这里覆盖成空方法，避免每 5 分钟一次同步就刷一行日志（自己的日志更清晰）。
        def log_message(self, fmt, *args):
            pass

        def _send_cors_headers(self):
            """允许跨域，方便以后用其它端口/工具调用接口。"""
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

        def _send_json(self, obj, status=200):
            """返回一段 JSON。"""
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self._send_cors_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            """浏览器跨域预检请求，直接回 204 表示允许。"""
            self.send_response(204)
            self._send_cors_headers()
            self.end_headers()

        def do_GET(self):
            # self.path 可能带查询参数（如 /?a=1），这里只取路径部分
            path = self.path.split("?")[0]

            if path == "/api/health":
                # 页面靠这个接口判断「本地服务在不在、企微配没配」
                self._send_json(
                    {
                        "ok": True,
                        "webhook": bool((config.get("webhook_url") or "").strip()),
                        "count": store.count(),
                    }
                )
                return

            if path in STATIC_FILES:
                filename, content_type = STATIC_FILES[path]
                self._send_page(WEB_DIR / filename, content_type)
                return

            self.send_error(404)

        def _send_page(self, file_path, content_type):
            """读取 web 目录里的静态文件并返回。"""
            try:
                with open(file_path, "rb") as f:
                    body = f.read()
            except FileNotFoundError:
                self._send_json({"error": "找不到页面文件：{}".format(file_path.name)}, 500)
                return

            self.send_response(200)
            self._send_cors_headers()
            self.send_header("Content-Type", content_type)
            # no-store：刷新页面时总是拿最新文件，改完代码不用清缓存
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            if self.path.split("?")[0] != "/api/sync":
                self.send_error(404)
                return

            # 1. 读取并解析请求体
            try:
                length = int(self.headers.get("Content-Length") or 0)
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
                incoming = payload.get("items") or []
                records = payload.get("records")  # 独立工作记录（可选，旧版页面没有）
                if not isinstance(incoming, list):
                    raise ValueError("items 不是数组")
                if records is not None and not isinstance(records, list):
                    raise ValueError("records 不是数组")
            except Exception:
                self._send_json({"error": "请求格式不对"}, 400)
                return

            # 2. 整体替换服务端保存的列表（页面数据为准）
            store.replace_items(incoming, records)
            self._send_json({"ok": True, "count": len(incoming)})

    # 绑定 127.0.0.1：只接受本机访问，更安全
    return ReminderHTTPServer(("127.0.0.1", port), Handler)
