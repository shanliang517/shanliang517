#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""提醒箱本地服务

做三件事：
1. 托管 reminder-box.html（页面走 http://127.0.0.1:8765，数据和服务同源）
2. 接收页面同步过来的待提醒条目，落盘保存
3. 后台每 15 秒检查一次，到点用企业微信群机器人把提醒推给你（页面关掉也能收到）

启动：
    python3 server.py
    然后浏览器打开 http://127.0.0.1:8765

配置企微推送：
    企业微信里建一个群（只有你自己，或把群静音）→ 群设置 → 群机器人 → 添加机器人
    → 复制 Webhook 地址，填到本目录 config.json 的 webhook_url，重启服务即可。
    config.json 首次启动会自动生成，且已加入 .gitignore，不会把地址提交进仓库。

只依赖 Python 3 标准库。
"""

import base64
import hashlib
import json
import os
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = os.path.dirname(os.path.abspath(__file__))
PAGE_FILE = os.path.join(BASE, "reminder-box.html")
CONFIG_FILE = os.path.join(BASE, "config.json")
DATA_DIR = os.path.join(BASE, "data")
STORE_FILE = os.path.join(DATA_DIR, "store.json")
SENT_FILE = os.path.join(DATA_DIR, "sent.json")

DEFAULT_CONFIG = {"port": 8765, "webhook_url": "", "interval_seconds": 15}

_lock = threading.Lock()
items = []
sent = {}
config = dict(DEFAULT_CONFIG)


def log(*args):
    line = time.strftime("%H:%M:%S") + " " + " ".join(str(a) for a in args)
    # pythonw / 后台启动时没有控制台，日志落到 data/service.log
    if sys.stdout is not None:
        print(line, flush=True)
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        path = os.path.join(DATA_DIR, "service.log")
        if os.path.exists(path) and os.path.getsize(path) > 1024 * 1024:
            os.replace(path, path + ".1")
        with open(path, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def save_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, path)


def post_json(url, payload):
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        raw = resp.read().decode("utf-8") or "{}"
    data = json.loads(raw)
    # 企业微信即使业务失败也返回 200，必须看 errcode
    if data.get("errcode") not in (0, None):
        raise RuntimeError("errcode={} errmsg={}".format(data.get("errcode"), data.get("errmsg")))
    return data


def send_image(url, data_url):
    try:
        raw = base64.b64decode(data_url.split(",", 1)[1])
    except Exception:
        return
    if len(raw) > 2 * 1024 * 1024:
        log("图片超过 2MB，已跳过")
        return
    post_json(url, {
        "msgtype": "image",
        "image": {"base64": base64.b64encode(raw).decode(), "md5": hashlib.md5(raw).hexdigest()},
    })


def send_item(it):
    url = (config.get("webhook_url") or "").strip()
    if not url:
        return False
    due = it.get("dueAt") or 0
    when = time.strftime("%m-%d %H:%M", time.localtime(due / 1000))
    text = (it.get("text") or "图片提醒").strip()
    content = '**⏰ 提醒**\n> {}\n> <font color="comment">{}</font>'.format(text, when)
    try:
        post_json(url, {"msgtype": "markdown", "markdown": {"content": content}})
        for img in (it.get("images") or [])[:3]:
            send_image(url, img)
        log("已推送：", text[:30])
        return True
    except Exception as e:
        log("推送失败：", e)
        return False


def worker():
    missing_warned = False
    while True:
        try:
            now = int(time.time() * 1000)
            with _lock:
                pending = [dict(i) for i in items
                           if not i.get("done") and i.get("dueAt") and i["dueAt"] <= now]
            if not (config.get("webhook_url") or "").strip():
                if pending and not missing_warned:
                    log("有到期提醒，但 config.json 里还没填 webhook_url")
                    missing_warned = True
            else:
                missing_warned = False
                for it in pending:
                    key = "{}@{}".format(it.get("id"), int(it["dueAt"]))
                    with _lock:
                        if key in sent:
                            continue
                    if send_item(it):
                        with _lock:
                            sent[key] = int(time.time())
                            save_json(SENT_FILE, sent)
                        time.sleep(2)  # 群机器人限 20 条/分钟，稍作间隔
        except Exception as e:
            log("检查出错：", e)
        time.sleep(max(5, int(config.get("interval_seconds", 15))))


class Handler(BaseHTTPRequestHandler):
    server_version = "ReminderBox"

    def log_message(self, fmt, *args):
        pass

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?")[0]
        if path in ("/", "/index.html", "/reminder-box.html"):
            try:
                with open(PAGE_FILE, "rb") as f:
                    body = f.read()
            except FileNotFoundError:
                self._json({"error": "找不到 reminder-box.html"}, 500)
                return
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path == "/api/health":
            with _lock:
                self._json({
                    "ok": True,
                    "webhook": bool((config.get("webhook_url") or "").strip()),
                    "count": len(items),
                })
        else:
            self.send_error(404)

    def do_POST(self):
        if self.path.split("?")[0] != "/api/sync":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            incoming = payload.get("items") or []
            if not isinstance(incoming, list):
                raise ValueError("items 不是数组")
        except Exception:
            self._json({"error": "请求格式不对"}, 400)
            return
        with _lock:
            items[:] = incoming
            save_json(STORE_FILE, {"items": items, "updatedAt": int(time.time())})
        self._json({"ok": True, "count": len(incoming)})


def main():
    global config, items, sent

    if not os.path.exists(CONFIG_FILE):
        save_json(CONFIG_FILE, DEFAULT_CONFIG)
        log("已生成 config.json，填入 webhook_url 即可开启企微推送")
    config = {**DEFAULT_CONFIG, **(load_json(CONFIG_FILE, {}) or {})}

    stored = load_json(STORE_FILE, {})
    items = stored.get("items") or []
    sent = load_json(SENT_FILE, {}) or {}

    port = int(config.get("port", 8765))
    threading.Thread(target=worker, daemon=True).start()

    try:
        httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    except OSError as e:
        log("端口 {} 启动失败：{}".format(port, e))
        sys.exit(1)

    log("提醒箱已启动：http://127.0.0.1:{}".format(port))
    log("企微推送：{}".format("已配置" if (config.get("webhook_url") or "").strip() else "未配置（config.json → webhook_url）"))
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        log("已停止")


if __name__ == "__main__":
    main()
