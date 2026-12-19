# 提醒箱

本机提醒与每周工作记录工具。页面和功能在两个版本中保持一致，后端实现不同。

## 版本目录

| 版本 | 状态 | 说明 | 启动方式 | 文档 |
|---|---|---|---|---|
| [v0.1-java](v0.1-java/) | 当前维护 | JDK 自带 HttpServer，无第三方依赖，页面资源打进 JAR | `start.bat` 或 `./start.sh` | [README](v0.1-java/README.md) |
| [v0.0-python](v0.0-python/) | 已封存 | 原 Python 标准库实现，保留源码、打包和自启脚本，不再新增功能 | `python start.py` | [README](v0.0-python/README.md) |

## 当前版本快速开始

进入 Java 版目录后运行：

```bash
cd v0.1-java
./start.sh
```

Windows 直接双击 `start.bat`。首次启动会自动编译并生成 `build/ReminderBox.jar`，然后打开：

```text
http://127.0.0.1:8765
```

`config.json` 和 `data/` 分别生成在对应版本的启动目录下，均被 Git 忽略。

> 两个版本不要同时运行，否则会发生端口占用和重复推送。Java 版与 Python 版的数据格式兼容，但迁移前仍建议先备份原 `config.json` 和 `data/`。
