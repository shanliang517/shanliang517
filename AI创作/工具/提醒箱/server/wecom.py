#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""企业微信群机器人推送。

只需一个 Webhook 地址即可发消息（群设置 → 群机器人 → 添加机器人 → 复制地址），
不用申请企业应用、不用维护 access_token。

企业微信支持的格式很多，这里只用到两种：
- markdown：发送提醒文字；
- image：发送页面里保存的截图（企业微信要求 base64 + md5）。
"""

import base64
import hashlib
import json
import time
import urllib.request

from .logger import log

# 企业微信图片消息对图片有大小限制，超过 2MB 直接跳过，避免整条推送失败
MAX_IMAGE_BYTES = 2 * 1024 * 1024


def _post_json(url, payload):
    """向企业微信 POST 一段 JSON，并检查返回的 errcode。"""
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        url, data=body, headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        raw = response.read().decode("utf-8") or "{}"

    data = json.loads(raw)
    # 注意：企业微信即使业务失败（比如 webhook 写错、频率超限）也返回 HTTP 200，
    # 真正的结果在响应体的 errcode 里，所以必须自己检查。
    if data.get("errcode") not in (0, None):
        raise RuntimeError(
            "errcode={} errmsg={}".format(data.get("errcode"), data.get("errmsg"))
        )
    return data


def _send_image(webhook_url, data_url):
    """发送一张图片。data_url 形如 data:image/jpeg;base64,xxxx。"""
    try:
        # 逗号前面是 "data:image/jpeg;base64"，后面才是真正的 base64 内容
        raw = base64.b64decode(data_url.split(",", 1)[1])
    except Exception:
        return  # 数据不合法就跳过这张图，不影响文字提醒

    if len(raw) > MAX_IMAGE_BYTES:
        log("图片超过 2MB，已跳过")
        return

    _post_json(
        webhook_url,
        {
            "msgtype": "image",
            "image": {
                "base64": base64.b64encode(raw).decode(),
                "md5": hashlib.md5(raw).hexdigest(),
            },
        },
    )


def send_weekly_summary(webhook_url, records, week_start, week_end):
    """推送一周完成总结（markdown）。

    records 是 store.records_between() 返回的记录，已按完成时间正序；
    week_start / week_end 是这一周的周一、周日（date 对象），只用于标题。
    上周没有任何记录时由调用方跳过，不打扰用户。
    """
    if not webhook_url:
        return False

    weekdays = "一二三四五六日"
    lines = [
        "**📋 上周完成总结**",
        "> <font color=\"comment\">{} 至 {}</font>".format(
            week_start.strftime("%m-%d"), week_end.strftime("%m-%d")
        ),
    ]
    for record in records:
        done_at = time.localtime(record["doneAt"] / 1000)
        text = (record.get("text") or "图片记录").strip()
        tested = "【已提测】" if record.get("tested") else ""
        lines.append("> {} 周{}：{}{}".format(
            time.strftime("%m-%d", done_at), weekdays[done_at.tm_wday], text, tested
        ))
        note = (record.get("doneNote") or "").strip()
        if note:
            lines.append("> <font color=\"comment\">备注：{}</font>".format(note))

    try:
        _post_json(
            webhook_url,
            {"msgtype": "markdown", "markdown": {"content": "\n".join(lines)}},
        )
        # 工作记录里的截图也推到企微；每条最多 3 张、整周最多 9 张，避免刷屏
        sent_images = 0
        for record in records:
            for image in (record.get("images") or [])[:3]:
                if sent_images >= 9:
                    break
                _send_image(webhook_url, image)
                sent_images += 1
            if sent_images >= 9:
                break
        log("已推送周总结：{} 条工作记录，{} 张图片".format(len(records), sent_images))
        return True
    except Exception as error:
        log("周总结推送失败：", error)
        return False


def send_item(webhook_url, item):
    """推送一条提醒（markdown 文字 + 最多 3 张图片）。

    返回 True 表示成功；失败会把原因写进日志并返回 False，
    由调用方决定要不要重试（下一轮检查会自动重试）。
    """
    if not webhook_url:
        return False

    due_at = item.get("dueAt") or 0
    when = time.strftime("%m-%d %H:%M", time.localtime(due_at / 1000))
    text = (item.get("text") or "图片提醒").strip()
    content = '**⏰ 提醒**\n> {}\n> <font color="comment">{}</font>'.format(text, when)

    try:
        _post_json(webhook_url, {"msgtype": "markdown", "markdown": {"content": content}})
        for image in (item.get("images") or [])[:3]:
            _send_image(webhook_url, image)
        log("已推送：", text[:30])
        return True
    except Exception as error:
        log("推送失败：", error)
        return False
