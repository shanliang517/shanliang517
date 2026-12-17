#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""提醒箱开机自启安装器（Windows）

原理：在「任务计划程序」里注册一个登录时触发的任务，用 pythonw.exe 无窗口运行
server.py，不需要管理员权限，也不需要把文件放进「启动」文件夹。

用法（在「提醒箱」目录下运行）：
    python autostart_win.py              安装（含失败自动重启）
    python autostart_win.py --restart    只给已存在的任务补上自动重启设置
    python autostart_win.py --uninstall  停止并删除自启任务
    python autostart_win.py --print      只打印将要注册的命令，不做修改

日志：AI创作/提醒箱/data/service.log
"""

import os
import shutil
import subprocess
import sys

LABEL = "ReminderBox"
BASE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(BASE, "server.py")


def pythonw():
    exe = sys.executable
    candidate = os.path.join(os.path.dirname(exe), "pythonw.exe")
    if os.path.exists(candidate):
        return candidate
    return shutil.which("pythonw") or exe


def task_command():
    return '"{}" "{}"'.format(pythonw(), SCRIPT)


def run(args):
    print("执行：" + subprocess.list2cmdline(args))
    return subprocess.run(args).returncode


def configure_restart():
    """开启「失败后自动重启」并去掉默认 72 小时运行上限。

    schtasks 命令行不支持这两个设置，只能借 PowerShell 改任务属性。
    """
    script = (
        "$ErrorActionPreference='Stop';"
        "$t=Get-ScheduledTask -TaskName '{label}';"
        "$s=$t.Settings;"
        "$s.RestartCount=999;"
        "$s.RestartInterval='PT1M';"
        "$s.ExecutionTimeLimit='PT0S';"
        "$s.MultipleInstances='IgnoreNew';"
        "Set-ScheduledTask -TaskName '{label}' -Settings $s | Out-Null;"
        "Write-Output 'ok'"
    ).format(label=LABEL)
    code = run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script])
    if code == 0:
        print("已开启：进程异常退出后 1 分钟自动重启；取消 72 小时运行上限；不重复启动多实例")
        return True
    print("自动重启设置失败（可能任务不存在或权限不足）。可手动设置：")
    print("  任务计划程序 → ReminderBox → 属性 → 设置 → 勾选「如果任务失败，按以下频率重新启动」")
    print("  同时把「如果任务运行时间超过以下时间，停止任务」取消勾选")
    return False


def install():
    if not os.path.exists(SCRIPT):
        print("当前目录下没有 server.py，请把脚本放到「提醒箱」目录里运行")
        return 1
    code = run(["schtasks", "/create", "/tn", LABEL, "/tr", task_command(),
                "/sc", "onlogon", "/f"])
    if code != 0:
        print("注册失败。可以改用「启动」文件夹方案，或手动在任务计划程序里新建登录触发任务。")
        return code
    configure_restart()
    run(["schtasks", "/run", "/tn", LABEL])
    print("")
    print("已安装：登录 Windows 后自动启动，地址 http://127.0.0.1:8765")
    print("查看日志：type \"{}\"".format(os.path.join(BASE, "data", "service.log")))
    return 0


def uninstall():
    run(["schtasks", "/end", "/tn", LABEL])
    code = run(["schtasks", "/delete", "/tn", LABEL, "/f"])
    if code != 0:
        print("没有找到名为 {} 的任务，可能已经卸载".format(LABEL))
    return 0


def main():
    if "--print" in sys.argv:
        print(task_command())
        return 0
    if sys.platform != "win32":
        print("这个脚本只在 Windows 上有效。macOS 请用同目录的 autostart.command")
        return 1
    if "--uninstall" in sys.argv:
        return uninstall()
    if "--restart" in sys.argv:
        return 0 if configure_restart() else 1
    return install()


if __name__ == "__main__":
    sys.exit(main())
