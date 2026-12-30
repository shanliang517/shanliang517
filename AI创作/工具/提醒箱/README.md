# 提醒箱

本机提醒与周任务工具。日常杂事用「提醒」，按周记录测试与反馈用「周任务」。两个版本页面一致，后端实现不同。

## 版本目录

| 版本 | 状态 | 说明 | 启动方式 | 文档 |
|---|---|---|---|---|
| [v0.1-java](v0.1-java/) | 当前维护 | JDK 自带 HttpServer，无第三方依赖，页面资源打进 JAR，含独立周任务页 | `start.bat` 或 `./start.sh` | [README](v0.1-java/README.md) |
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

打开后有两个页面：

- `http://127.0.0.1:8765/`：日常提醒；
- `http://127.0.0.1:8765/tasks`：周任务，按提测时间归周，支持反馈、关联、积分和归档。

界面参考泰拉瑞亚 Wiki：柔焦的日光森林横幅、深藏青半透明面板、圆角按钮与左侧导航，选中项为浅蓝高亮；右上角可切换「地表（亮）/ 地下（暗）」两套外观（地下为发光水晶洞穴），两个页面共用同一套主题。

`config.json` 和 `data/` 分别生成在对应版本的启动目录下，均被 Git 忽略。

> 两个版本不要同时运行，否则会发生端口占用和重复推送。换到 Java 版时，在 `v0.1-java` 里运行 `./migrate.sh`（Windows 双击 `migrate.bat`）即可一键备份并迁移 `config.json` 与 `data/`，加 `--start` 迁移后直接启动；浏览器里的提醒按端口自动沿用。
