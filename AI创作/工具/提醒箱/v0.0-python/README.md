# 提醒箱（Reminder Box）

一个跑在本机的轻量提醒工具：在网页里记下要做的事，到点后通过页面弹窗提醒，并可用企业微信群机器人把提醒推到手机。

无需数据库、无需第三方 Python 依赖，数据和配置都保存在本地。

- 文档版本：v1.0
- 最后更新：2026-12-18

---

## 目录

- [1. 项目简介](#1-项目简介)
- [2. 功能特性](#2-功能特性)
- [3. 使用说明](#3-使用说明)
- [4. 技术架构](#4-技术架构)
- [5. 目录结构](#5-目录结构)
- [6. 环境要求](#6-环境要求)
- [7. 快速开始](#7-快速开始)
- [8. 配置说明](#8-配置说明)
- [9. 开机自启](#9-开机自启)
- [10. 数据存储与备份](#10-数据存储与备份)
- [11. HTTP API](#11-http-api)
- [12. 推送逻辑](#12-推送逻辑)
- [13. 日志与故障排查](#13-日志与故障排查)
- [14. 开发说明](#14-开发说明)
- [15. 安全与隐私](#15-安全与隐私)

---

## 1. 项目简介

提醒箱由两部分组成：

| 组成 | 说明 |
|---|---|
| 网页端 | 录入、展示、编辑提醒，到点在页面内弹窗 |
| 本地服务 | 托管网页、接收同步数据、后台定时检查并通过企微机器人推送 |

浏览器打开 `http://127.0.0.1:8765` 即可使用。页面关闭后，只要本地服务还在运行，到点仍会推送企微消息。

也可以直接双击 `web/index.html` 当纯本地清单使用，但此时没有本地服务，不会推送企微，也不会有后台检查。

---

## 2. 功能特性

- 文字提醒 + 截图/图片提醒，支持粘贴和拖拽
- 快捷时间：1 小时后、今天 18:00、明天 09:00、不提醒
- 未选择时间时自动使用默认时间（见 3.1）
- 逾期提醒置顶并高亮，今日待办与之后待办分组展示
- 到点页内弹窗，可「稍后提醒」（10 分钟 / 1 小时 / 明天）
- 可选浏览器系统通知，切到其他标签页也能收到
- 完成、编辑、删除提醒
- 独立的「工作记录」：手动记一笔完成事项，和提醒列表完全隔离
- 「完成记录」按周查看，一键复制周总结；默认每周二 09:30 企微推送上周总结
- 数据优先存 IndexedDB，不可用时自动退回 localStorage
- 支持导出 / 导入 JSON 备份
- 页面每 5 分钟与本地服务同步一次，服务端每 15 秒检查到期提醒
- 企微推送支持 markdown 文本 + 图片，按 `id@到期时间` 去重，避免重复推送
- 可打包为 Windows 单文件 exe，可配置开机自启

---

## 3. 使用说明

### 3.1 默认提醒时间

| 操作 | 结果 |
|---|---|
| 手动选择时间 | 按所选时间提醒一次 |
| 不选时间直接保存 | 自动设为**今天 16:40**；若今天 16:40 已过，顺延到**明天 16:40** |
| 先点「不提醒」再保存 | 不设置提醒时间，只作为清单项保留 |

所有提醒均为**一次性**，目前没有「每天重复」功能。

### 3.2 快捷时间按钮

- `1 小时后`：当前时间 + 1 小时
- `今天 18:00`：今天 18:00；若已过则改为明天 18:00
- `明天 09:00`：明天上午 9 点
- `不提醒`：清空时间，并标记为「不提醒」

### 3.3 到点提醒

- 页面每 10 秒检查一次是否有到期提醒；
- 到期后弹出页内提示，可稍后提醒或标记完成；
- 同一提醒在同一个到期时间只会弹一次；
- 修改提醒时间后，会重新计算并允许再次提醒。

### 3.4 图片

- 支持选择文件、粘贴截图、拖拽图片；
- 图片在保存前会压缩，减少存储占用；
- 服务端推送时，单张图片上限 2 MB，每条提醒最多推送前 3 张。

### 3.5 工作记录与周总结（和提醒隔离）

两套数据互不混用：

- **提醒**：每天的工作杂事，勾选完成只会改变提醒状态；
- **工作记录**：每周完成总结的来源，只在「📋 完成记录」面板里手动维护。

记一笔的字段：

| 字段 | 说明 |
|---|---|
| 内容 | 必填，完成了什么 |
| 备注 | 可选，补充用例、影响范围等 |
| 已提测 | 可选，勾选后总结中带「已提测」标记 |
| 图片 | 可选，支持选择图片或直接粘贴截图，点击缩略图可看大图 |
| 完成时间 | 默认现在，可手动改，用于补记前几天的事 |

- 工作记录独立存 IndexedDB 的 `logs` 表（不可用时退回 localStorage），删除提醒不会影响记录；
- 面板按天分组展示，支持切换本周 / 上周（一周从周一开始），可单条删除；
- 「复制周总结」生成可直接粘贴进周报的文本，例如：

```text
上周完成：
- 12-14 周一：修复订单页金额精度问题【已提测】
  备注：补充了 3 条边界用例
```

- 本地服务在线时，默认每周二 09:30 把**上周**记录推送到企微，含记录里的图片（每条最多 3 张、整周最多 9 张）；上周无记录则不推送；
- 工作记录随 `/api/sync` 的 `records` 字段同步到服务端，导出备份时也会一并包含。

---

## 4. 技术架构

```text
┌─────────────────────────────┐
│ 浏览器（web/）               │
│ HTML + CSS + 原生 JS         │
│ IndexedDB / localStorage     │
└──────────────┬──────────────┘
               │ POST /api/sync（每 5 分钟或数据变化时）
               ▼
┌─────────────────────────────┐
│ 本地服务（server/）           │
│ Python 标准库 http.server    │
│ ├─ 托管静态页面              │
│ ├─ 保存同步数据到 data/      │
│ └─ 后台线程每 15 秒检查      │
└──────────────┬──────────────┘
               │ 企业微信群机器人 Webhook
               ▼
        手机 / 企业微信
```

- 前端不依赖任何框架或构建工具；
- 后端只使用 Python 标准库，无需 `pip install`；
- 服务默认只监听 `127.0.0.1`，不暴露到局域网。

---

## 5. 目录结构

```text
提醒箱/
├── start.py                  # 启动入口：python start.py
├── README.md                 # 本文档
├── icon.ico                  # Windows exe 图标
├── 打包exe.bat               # 一键打包 Windows exe（转调 build_exe.bat）
├── build_exe.bat             # 实际的 PyInstaller 打包脚本
├── 打包安装包.bat            # 重新打包 exe 并调用 Inno Setup 生成安装包
├── ReminderBox.iss           # Inno Setup 安装包脚本
├── 更新自启.bat              # 一键更新 Windows 自启任务
├── server/                   # 后端
│   ├── __init__.py
│   ├── app.py                # 组装配置、存储、调度、HTTP 服务
│   ├── config.py             # 路径常量、config.json 读写
│   ├── http_server.py        # 静态页面 + /api/health + /api/sync
│   ├── logger.py             # 控制台与文件日志（1 MB 轮转）
│   ├── scheduler.py          # 后台线程：定时检查到期提醒
│   ├── store.py              # 提醒数据与已推送记录
│   └── wecom.py              # 企业微信群机器人推送
├── web/                      # 前端
│   ├── index.html            # 页面结构
│   ├── style.css             # 样式与深色模式
│   ├── app.js                # 页面逻辑
│   └── icon.svg              # 网页图标 / 页内 Logo
├── scripts/                  # 开机自启
│   ├── autostart_windows.py  # Windows 任务计划程序安装器
│   └── autostart_macos.command
├── config.json               # 本地配置（首次运行生成，不入库）
└── data/                     # 运行数据（不入库）
    ├── store.json            # 服务端保存的提醒列表
    ├── sent.json             # 已推送记录，用于去重
    └── service.log           # 运行日志
```

---

## 6. 环境要求

| 场景 | 要求 |
|---|---|
| 源码运行 | Python 3.8+（推荐 3.9+），无第三方依赖 |
| 打包 exe | Windows + Python 3.8+，首次打包需联网安装 PyInstaller |
| 浏览器 | Chrome / Edge / Firefox 等现代浏览器 |
| 企微推送 | 企业微信群机器人 Webhook（可选） |

---

## 7. 快速开始

### 7.1 源码运行

在「提醒箱」目录打开命令行：

```bash
python start.py
```

或：

```bash
python -m server.app
```

看到下面的日志即启动成功：

```text
提醒箱已启动：http://127.0.0.1:8765
```

浏览器访问：

```text
http://127.0.0.1:8765
```

首次运行会在项目根目录生成 `config.json` 和 `data/`。

### 7.2 打包 Windows exe

在 Windows 上双击：

```text
打包exe.bat
```

脚本会：

1. 检查 `python` 或 `py` 命令；
2. 缺少 PyInstaller 时自动安装；
3. 打包 `start.py`，并把 `web/` 和 `icon.ico` 打进 exe；
4. 在同目录生成 `ReminderBox.exe`。

生成后直接双击 `ReminderBox.exe`，会自动打开浏览器。`config.json` 和 `data/` 始终位于 exe 同目录。

> 打包需要 Python，但生成后的 exe 可以在没有 Python 的电脑上运行。
> 不建议把 exe 放进 `C:\Program Files`，避免没有写配置文件的权限。

### 7.3 生成 Windows 安装包

先安装 [Inno Setup 6](https://jrsoftware.org/isdl.php)（保持默认安装路径），然后双击：

```text
打包安装包.bat
```

脚本会先用最新代码重新生成 `ReminderBox.exe`，再编译 `ReminderBox.iss`，输出：

```text
installer\ReminderBox-Setup.exe
```

安装包特性：

- 默认安装到 `%LOCALAPPDATA%\Programs\ReminderBox`，不需要管理员权限；
- 可选创建桌面快捷方式，并创建开始菜单入口；
- 覆盖升级时保留用户自己的 `config.json` 和 `data/`；
- 卸载时不会主动删除用户配置与运行数据；
- 目标电脑不需要安装 Python。

只重新打包 exe 时，仍可双击 `打包exe.bat`。

---

## 8. 配置说明

`config.json` 首次启动自动生成，已被 `.gitignore` 忽略：

```json
{
  "port": 8765,
  "webhook_url": "",
  "interval_seconds": 15,
  "weekly_summary": { "enabled": true, "weekday": 2, "time": "09:30" }
}
```

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `port` | number | 8765 | 本地网页端口 |
| `webhook_url` | string | 空 | 企业微信群机器人地址，留空则不推送 |
| `interval_seconds` | number | 15 | 后台检查到期提醒的间隔，最小 5 秒 |
| `weekly_summary.enabled` | bool | true | 是否推送每周完成总结 |
| `weekly_summary.weekday` | number | 2 | 推送星期，1~7 对应周一到周日 |
| `weekly_summary.time` | string | 09:30 | 推送时间，24 小时制；到点后的下一轮检查触发 |

修改配置后需要重启服务。

### 8.1 企业微信群机器人

1. 在企业微信中新建一个群（可以只有自己，或把群消息静音）；
2. 群设置 → 群机器人 → 添加机器人；
3. 复制 Webhook 地址；
4. 填入 `config.json` 的 `webhook_url`；
5. 重启服务，日志出现「企微推送：已配置」即生效。

推送内容示例：

```text
⏰ 提醒
> 下班前关闭 bug #1234
> 12-18 16:40
```

---

## 9. 开机自启

### 9.1 Windows（推荐）

在「提醒箱」目录执行：

```bat
python scripts\autostart_windows.py
```

它会注册一个名为 `ReminderBox` 的登录触发任务，使用 `pythonw.exe` 后台运行 `start.py`，并设置：

- 异常退出后 1 分钟自动重启；
- 不限制单次运行时长；
- 已在运行时不再启动第二个实例。

其他命令：

```bat
python scripts\autostart_windows.py --restart     # 仅补上自动重启设置
python scripts\autostart_windows.py --uninstall   # 停止并删除任务
python scripts\autostart_windows.py --print       # 只打印将注册的命令
```

也可以直接双击 `更新自启.bat` 完成安装或更新。

### 9.2 macOS（可选）

```bash
bash scripts/autostart_macos.command
bash scripts/autostart_macos.command --uninstall
```

### 9.3 注意

- **不要同时运行 Python 版和 exe 版**，否则会重复推送；
- Windows 下同一端口只允许一个实例，第二个实例会启动失败并写日志；
- 如果长期使用 exe，建议删除旧的 Python 自启任务：

```bat
schtasks /delete /tn ReminderBox /f
```

---

## 10. 数据存储与备份

前端数据：

- 首选 IndexedDB；
- 隐私模式等场景自动退回 localStorage；
- 清空浏览器站点数据会丢失提醒。

服务端数据：

- `data/store.json`：页面同步上来的提醒列表；
- `data/sent.json`：已推送记录，避免重复推送；
- `data/service.log`：服务日志，超过 1 MB 会轮转为 `service.log.1`。

备份方式：

- 页面底部「导出备份」生成 JSON 文件；
- 「导入备份」可恢复；
- 也可以直接复制 `data/` 与 `config.json`。

---

## 11. HTTP API

服务默认监听 `127.0.0.1:8765`，所有接口均返回 JSON。

### 11.1 GET /api/health

用于页面判断本地服务是否在线、企微是否配置。

响应：

```json
{
  "ok": true,
  "webhook": true,
  "count": 3
}
```

| 字段 | 说明 |
|---|---|
| `ok` | 服务正常 |
| `webhook` | 是否已配置 webhook |
| `count` | 服务端当前保存的提醒数 |

### 11.2 POST /api/sync

页面把「未完成且设置了时间」的提醒整体同步给服务端，服务端以本次请求为准整体替换；
同时通过可选的 `records` 字段同步独立的工作记录（周总结），用于周二周总结推送。

请求：

```json
{
  "items": [
    {
      "id": "lq3k9a2f",
      "text": "下班前关闭 bug #1234",
      "dueAt": 1766047200000,
      "done": false,
      "images": [
        "data:image/jpeg;base64,...."
      ]
    }
  ],
  "records": [
    {
      "id": "ab12cd3e",
      "text": "修复订单页金额精度问题",
      "doneAt": 1766047200000,
      "doneNote": "补充了 3 条边界用例",
      "tested": true
    }
  ]
}
```

响应：

```json
{
  "ok": true,
  "count": 1
}
```

说明：

- `dueAt` 为毫秒时间戳；
- `images` 为 dataURL 数组，可为空；
- `records` 为工作记录数组，可省略；省略时保留服务端已有记录；
- 请求体不是合法 JSON 时返回 `400`。

---

## 12. 推送逻辑

1. 后台线程每 `interval_seconds` 秒扫描一次；
2. 找出 `done = false` 且 `dueAt <= 当前时间` 的提醒；
3. 用 `id@dueAt` 作为去重键，已推送过则跳过；
4. 先发送 markdown 文本，再依次发送最多 3 张图片；
5. 推送成功后在 `data/sent.json` 记录去重键；
6. 单张图片超过 2 MB 会跳过并写日志；
7. 企业微信即使业务失败也会返回 HTTP 200，因此必须检查响应里的 `errcode`。

周总结推送：

1. 同一轮检查中，到达 `weekly_summary` 配置的星期与时间后触发；
2. 统计范围为上周一 00:00 至本周一 00:00 的 `records`；
3. 用 `weekly@上周一日期` 作为去重键，同一周只推一次；
4. 上周没有任何记录时跳过推送，仅写日志。

---

## 13. 日志与故障排查

日志位置：

- 源码运行：控制台 + `data/service.log`
- exe 运行：exe 同目录的 `data/service.log`

常见问题：

| 现象 | 原因 | 处理 |
|---|---|---|
| 页面显示「未连接本地服务」 | 服务未启动或端口不一致 | 启动 `start.py`，检查 `config.json` 的 `port` |
| 启动提示端口被占用 | 已有另一个实例在运行 | `netstat -ano \| findstr :8765` 找到 PID 后结束进程 |
| 收不到企微推送 | 未配置 webhook / key 失效 / 网络不通 | 检查 `config.json`，重启后看日志是否「已配置」 |
| 同一提醒推送两次 | Python 版和 exe 同时运行 | 只保留一个运行方式 |
| `/icon.svg` 返回 404 | 运行的是旧 exe 或旧进程 | 拉取最新代码后重新打包，并结束旧进程 |
| 页面图标是破图 | exe 没有打包 `web/icon.svg` | 重新运行 `打包exe.bat` |
| `python` 不是内部或外部命令 | Python 未加入 PATH | 用 `py`，或在 PyCharm 终端里用解释器完整路径 |
| exe 被杀毒软件拦截 | PyInstaller 单文件 exe 常见误报 | 添加信任/白名单 |
| 双击 exe 一闪而过 | 端口被占用等启动错误 | 用命令行运行 exe 查看提示 |

---

## 14. 开发说明

### 14.1 后端模块职责

| 文件 | 职责 |
|---|---|
| `server/config.py` | 路径常量、默认配置、JSON 读写 |
| `server/logger.py` | 统一日志输出与轮转 |
| `server/store.py` | 提醒列表、已推送记录、线程安全读写 |
| `server/wecom.py` | 企微 markdown 与图片推送 |
| `server/scheduler.py` | 到期检查循环 |
| `server/http_server.py` | 静态文件白名单、API 路由、端口复用策略 |
| `server/app.py` | 启动流程组装 |

### 14.2 前端结构

`web/app.js` 按功能分节：

1. 存储（IndexedDB / localStorage）
2. 时间与格式化
3. 渲染列表
4. 输入区与图片
5. 提醒弹窗
6. 与本地服务同步
7. 导入导出

### 14.3 新增快捷时间

1. 在 `web/index.html` 的 `#chips` 中增加按钮，设置 `data-preset`；
2. 在 `web/app.js` 的 `applyPreset()` 中处理该值；
3. 若需要默认时间逻辑，修改 `defaultDueAt()`。

### 14.4 约定

- 后端只使用标准库，避免增加部署成本；
- 静态文件使用白名单，不直接暴露 `web/` 目录；
- 日志、配置、数据、打包产物不提交仓库；
- 修改页面后无需构建，刷新即可。

---

## 15. 安全与隐私

- `config.json` 含企微 Webhook，属于个人凭据，已被 `.gitignore` 忽略；
- 服务仅监听 `127.0.0.1`，局域网其他设备无法访问；
- 提醒数据默认只保存在本机浏览器与 `data/`；
- 只有到点推送时，提醒内容和图片才会发送到企业微信；
- `.uploads/`、`data/`、`config.json`、`build/`、`ReminderBox.exe` 均不应提交到仓库。
