#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""提醒箱开机自启安装器（Windows）。

原理：在「任务计划程序」里注册一个「登录时触发」的任务，用 pythonw.exe
无窗口运行项目根目录的 start.py。不需要管理员权限，也不用把文件丢进「启动」文件夹。

用法（在「提醒箱」目录下打开命令行）：
    python scripts\\autostart_windows.py              安装（含失败自动重启）
    python scripts\\autostart_windows.py --restart    只给已存在的任务补上自动重启设置
    python scripts\\autostart_windows.py --uninstall  停止并删除自启任务
    python scripts\\autostart_windows.py --print      只打印将要注册的命令，不做修改

注意：如果之前装过旧版本（任务指向旧的 server.py），重新运行一次安装命令即可，
schtasks /f 会把任务覆盖成新的 start.py 路径。

日志位置：提醒箱/data/service.log
"""

import os
import shutil
import subprocess
import sys

LABEL = "ReminderBox"  # 任务计划程序里显示的任务名

# scripts/ 的上一级就是项目根目录（提醒箱/）
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
START_SCRIPT = os.path.join(ROOT, "start.py")


def pythonw():
    """找到 pythonw.exe（无控制台窗口的 Python）。

    和 python.exe 的区别：pythonw 不会弹出黑色命令行窗口，适合后台常驻。
    找不到时退回当前解释器，虽然会带窗口，但功能不受影响。
    """
    exe = sys.executable
    candidate = os.path.join(os.path.dirname(exe), "pythonw.exe")
    if os.path.exists(candidate):
        return candidate
    return shutil.which("pythonw") or exe


def task_command():
    """任务实际执行的命令行：pythonw.exe "…/start.py" """
    return '"{}" "{}"'.format(pythonw(), START_SCRIPT)


def run(args):
    """执行一条命令，并把要执行的命令打印出来，方便用户知道发生了什么。"""
    print("执行：" + subprocess.list2cmdline(args))
    return subprocess.run(args).returncode


def configure_restart():
    """开启「失败后自动重启」，并去掉默认的 72 小时运行上限。

    schtasks 命令行不支持这两个设置，只能借 PowerShell 修改任务属性：
    - RestartCount=999 / RestartInterval=PT1M：异常退出后 1 分钟重启；
    - ExecutionTimeLimit=PT0S：不限制单次运行时长（PT0S 表示无限制）；
    - MultipleInstances=IgnoreNew：已经在跑时不再启动第二个实例。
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

    # PowerShell 不可用或被安全策略拦下时，给出手动操作步骤
    print("自动重启设置失败（可能任务不存在或权限不足）。可手动设置：")
    print("  任务计划程序 → ReminderBox → 属性 → 设置 → 勾选「如果任务失败，按以下频率重新启动」")
    print("  同时把「如果任务运行时间超过以下时间，停止任务」取消勾选")
    return False


def install():
    """注册登录自启任务，并立即启动一次。"""
    if not os.path.exists(START_SCRIPT):
        print("找不到 {}，请确认脚本放在「提醒箱/scripts」目录里".format(START_SCRIPT))
        return 1

    code = run(
        ["schtasks", "/create", "/tn", LABEL, "/tr", task_command(), "/sc", "onlogon", "/f"]
    )
    if code != 0:
        print("注册失败。可以改用「启动」文件夹方案，或手动在任务计划程序里新建登录触发任务。")
        return code

    configure_restart()
    run(["schtasks", "/run", "/tn", LABEL])  # 不用等下次登录，现在就启动

    print("")
    print("已安装：登录 Windows 后自动启动，地址 http://127.0.0.1:8765")
    print("查看日志：type \"{}\"".format(os.path.join(ROOT, "data", "service.log")))
    return 0


def uninstall():
    """停止并删除自启任务。"""
    run(["schtasks", "/end", "/tn", LABEL])
    code = run(["schtasks", "/delete", "/tn", LABEL, "/f"])
    if code != 0:
        print("没有找到名为 {} 的任务，可能已经卸载".format(LABEL))
    return 0


def main():
    # --print 只查看命令，不修改系统，适合先确认路径对不对
    if "--print" in sys.argv:
        print(task_command())
        return 0

    if sys.platform != "win32":
        print("这个脚本只在 Windows 上有效。macOS 请用同目录的 autostart_macos.command")
        return 1

    if "--uninstall" in sys.argv:
        return uninstall()
    if "--restart" in sys.argv:
        return 0 if configure_restart() else 1

    return install()


if __name__ == "__main__":
    sys.exit(main())
