# 提醒箱 v0.1（Java 版）

本机提醒与周任务工具，包含两个页面：

| 页面 | 地址 | 用途 |
|---|---|---|
| 提醒 | `http://127.0.0.1:8765/` | 每天的工作杂事，到点页内弹窗、企微推送 |
| 周任务 | `http://127.0.0.1:8765/tasks` | 按周记录任务、测试、反馈与归档，周二汇总 |

后端只使用 JDK 标准库和 `com.sun.net.httpserver`，不使用 Spring、Maven 或第三方依赖。页面资源打包在 JAR 内，运行不依赖外置 `web/` 目录。

界面参考泰拉瑞亚 Wiki，提供两套外观，右上角「地表 / 地下」切换，选择保存在本机：

- **地表世界（亮版，默认）**：柔焦日光森林横幅（光斑、树影、草地），深藏青半透明面板，草绿主按钮；
- **地下世界（暗版）**：发光水晶与菌光洞穴横幅，冷灰蓝石壁面板，青色主按钮。

两页共用 `theme.css` 与 `common.js`，主题只切换 `html[data-theme]` 上的 CSS 变量；页面自身只保留各自的布局和业务逻辑。正文使用系统中文字体，背景与横幅用 SVG 渐变和高斯模糊做柔焦，不使用像素字体或像素块。

后端按职责分层：`core`（JSON、文件、日志）、`config`（配置）、`store`（任务模型与数据）、`job`（定时任务）、`push`（企微）、`web`（HTTP 与静态资源）。

## 1. 环境要求

- JDK 8 或更新版本，需要 `java`、`javac`、`jar`；
- Chrome、Edge、Firefox 等现代浏览器；
- 企业微信群机器人 Webhook（可选）。

构建使用 `javac -source 1.8 -target 1.8`，生成 Java 8 字节码（major 52），JDK 8 自身也能构建。

## 2. 构建与运行

Linux / macOS：

```bash
chmod +x build.sh start.sh
./start.sh
```

Windows 双击 `start.bat`，或执行：

```bat
start.bat
```

只构建：

```bash
./build.sh     # 产物 build/ReminderBox.jar
```

直接运行：

```bash
java -jar build/ReminderBox.jar
java -jar build/ReminderBox.jar --no-browser
```

启动后自动打开 `http://127.0.0.1:8765`。`config.json` 和 `data/` 创建在**当前工作目录**，建议在本目录启动。

## 3. 配置

首次启动生成 `config.json`；旧配置缺失的新字段会自动补全并回写。

```json
{
  "port": 8765,
  "webhook_url": "",
  "interval_seconds": 15,
  "daily_reminder": {
    "enabled": true,
    "weekdays": [1, 2, 3, 4, 5, 6],
    "time": "08:30"
  },
  "weekly_summary": {
    "enabled": true,
    "weekday": 2,
    "time": "09:30"
  }
}
```

| 字段 | 默认值 | 说明 |
|---|---|---|
| `port` | 8765 | 本地网页端口 |
| `webhook_url` | 空 | 企微群机器人地址，留空则不推送 |
| `interval_seconds` | 15 | 后台检查间隔，最小 5 秒 |
| `daily_reminder.enabled` | true | 是否发送每日填写提醒 |
| `daily_reminder.weekdays` | 1～6 | 1～7 表示周一至周日，默认周一至周六 |
| `daily_reminder.time` | 08:30 | 每日提醒时间，到点后的下一轮检查触发 |
| `weekly_summary.enabled` | true | 是否发送周任务汇总 |
| `weekly_summary.weekday` | 2 | 默认周二 |
| `weekly_summary.time` | 09:30 | 周汇总时间 |

企业微信群机器人：群设置 → 群机器人 → 添加机器人 → 复制 Webhook 填入 `webhook_url`，重启服务。

## 4. 周任务

### 4.1 状态流转

```text
待完成 --完成--> 待开发测试 --提测--> 已提测
已提测 --填写反馈--> 反馈解决中 --反馈提测--> 已提测
已提测 / 反馈解决中 --完成--> 归档（需积分分配完毕）
```

- 新增任务默认「待完成」；新增时勾选「已提测」则直接进入「已提测」；
- 「反馈」可填写文字和截图，保存后进入「反馈解决中」；
- 「反馈提测」会**更新提测时间**，任务随之移动到新的一周；
- 「完成」在测试/反馈阶段表示归档，归档前必须先把积分分配完（见 4.4）；
- 每条任务都提供「删除」，删除前会确认，并清理其它任务对它的关联。

### 4.2 周归属

按任务**最后一次进入「已提测」的时间 `testedAt`** 归周，一周从周一开始、周日结束。

- 没有 `testedAt` 的「待完成 / 待开发测试」进入「进行中」，不参与周统计；
- 跨周仍未归档的任务也会留在「进行中」，避免切换周后找不到；
- 反馈不会改变周归属，只有「提测 / 反馈提测」会刷新 `testedAt`；
- 页面支持本周 / 上周切换，统计本周新增、各状态数量。

### 4.3 新增、编辑、反馈与关联

- 新增字段：内容、备注、图片、功能模块、任务日期、是否已提测、任务点、关联任务；
- 任务分级为「功能模块 → 任务 → 任务点」：任务本身是主体，功能模块只是任务上的标签，用来筛选；任务点挂在任务下，作为可勾选的追加步骤；
- 「功能模块」可留空，输入过的模块会出现在候选里；有模块时页面出现筛选条，点「全部 / 某模块」只看该模块的任务与统计；
- 任务点在新增表单和「编辑」里都能追加或删除，卡片上直接勾选，标题上方显示完成进度（如 2/3）；
- 每条任务都提供「编辑」，可随时**修改备注、功能模块、任务点、增删图片**（支持选择、粘贴、拖拽，点缩略图 ✕ 移除），任务内容与日期不变；
- 关联任务改为按钮：点击打开选择弹层，可按功能模块筛选、按内容搜索，勾选要关联的任务后确定，卡片上显示「关联：任务标题」；
- 「复制周总结」按 `testedAt` 生成本周/上周的纯文本，包含功能模块、任务点进度、积分明细和合计，可直接粘贴进周报。

### 4.4 积分

提测代表开发工作完成，可以开始记录积分；归档代表任务正式结束。

- 提测后（「已提测」「反馈解决中」）卡片出现积分区，可填写**总积分**和**已分配积分**；
- **未分配积分 = 总积分 − 已分配积分**，由页面实时计算，不单独存储；
- 支持两位小数，已分配不能超过总积分；
- 点击「完成」归档时校验：未填写总积分或未分配积分不为 0，会提示并阻止归档；
- 归档后积分变为只读，卡片显示「积分：总 X · 已分配 Y · 未分配 Z」；
- 典型节奏：提测后发一部分积分，测试通过再发一部分，正式上线发完剩余积分后归档。

### 4.5 旧数据迁移

首次打开周任务页且任务为空时，会把旧「完成记录」迁移为周任务：

- 来源：IndexedDB `reminder-box` 的 `logs` 表、localStorage `reminder-box:worklogs`；
- 迁移后状态「已提测」，`testedAt` 取原完成时间，内容、备注、图片保留；
- 旧数据不删除；迁移只执行一次，删除任务后不会重新迁回。

## 5. 数据文件

运行数据都在 `data/`：

| 文件 | 说明 |
|---|---|
| `tasks.json` | 周任务列表（服务端副本，用于推送） |
| `store.json` | 提醒列表，以及旧版同步的 `records` |
| `sent.json` | 去重键：`id@dueAt`、`daily@日期`、`weekly@上周一` |
| `service.log` | 日志，1 MB 轮转 |

周任务以浏览器 IndexedDB 为主，页面变更后全量同步到 `tasks.json`；浏览器数据为空时会尝试从服务端恢复。

## 6. HTTP API

仅监听 `127.0.0.1`，均返回 JSON。

### GET /api/health

```json
{"ok": true, "webhook": false, "count": 0, "taskCount": 3}
```

### GET /api/tasks

```json
{"tasks": [{"id": "...", "text": "...", "status": "tested"}]}
```

### POST /api/tasks

```json
{
  "tasks": [
    {
      "id": "ab12cd3e",
      "text": "修复订单页金额精度",
      "note": "补充 3 条用例",
      "images": [],
      "status": "tested",
      "createdAt": 1766047200000,
      "updatedAt": 1766047200000,
      "testedAt": 1766047200000,
      "archivedAt": null,
      "pointsTotal": 10,
      "pointsAllocated": 6.5,
      "feedbacks": [
        {"id": "f1", "text": "测试发现边界问题", "images": [], "createdAt": 1766047200000}
      ],
      "linkedTaskIds": []
    }
  ]
}
```

全量替换并写入 `data/tasks.json`；非法 JSON、`tasks` 非数组、元素非对象、缺少 `id` 时返回 400。

### POST /api/sync

提醒页使用，整体替换 `items`；可选的 `records` 为旧版兼容字段，新页面不再发送。

### 静态页面

`/`、`/index.html`、`/theme.css`、`/style.css`、`/common.js`、`/app.js`、`/icon.svg`、`/bg.svg`、`/bg-cave.svg`、`/tasks`、`/tasks.html`、`/tasks.js`、`/tasks.css`，均带 `Cache-Control: no-store`。

## 7. 推送逻辑

### 7.1 到期提醒

每 `interval_seconds` 秒扫描未完成且 `dueAt <= 现在` 的提醒，按 `id@dueAt` 去重，推送 markdown 文本和最多 3 张图片；单张图片上限 2 MB，企业微信返回的 `errcode` 必须为 0。

### 7.2 每日填写提醒

默认周一至周六 08:30，推送标题「📋 周任务」，内容包含：

- 日期与星期；
- 提醒填写今日任务；
- `/tasks` 页面链接；
- 当前未归档任务数量。

按 `daily@yyyy-MM-dd` 去重，同一天只发一次；未配置 webhook 时不发送、不写去重键。

### 7.3 周二周任务汇总

默认周二 09:30，统计**上周一 00:00 至本周一 00:00 内 `testedAt` 的任务**：

- 标题「📋 周任务」，列出内容、测试日期、当前状态、备注、积分和反馈条数；
- 已填写总积分的任务显示「积分：总 X · 已分配 Y · 未分配 Z」，消息末尾追加合计；
- 任务图片与反馈图片合计最多 9 张；
- 按 `weekly@上周一日期` 去重；
- 上周无任务时跳过，仅写日志。

## 8. 目录结构

```text
v0.1-java/
├── src/main/java/com/reminderbox/
│   ├── Main.java                  # 启动入口
│   ├── core/                      # 基础设施
│   │   ├── Json.java              # JSON 解析与序列化
│   │   ├── JsonFile.java          # JSON 文件读写
│   │   ├── Io.java                # Java 8 流工具
│   │   └── Log.java               # 日志与轮转
│   ├── config/Config.java         # 配置与路径
│   ├── store/                     # 数据层
│   │   ├── Task.java              # 不可变任务模型
│   │   ├── Feedback.java          # 测试反馈
│   │   ├── TaskJson.java          # 任务 JSON 编解码与校验
│   │   └── Store.java             # 提醒、任务、去重数据
│   ├── job/Scheduler.java         # 到期、每日提醒、周汇总
│   ├── push/WeCom.java            # 企微推送
│   └── web/
│       ├── HttpApi.java           # 路由与 API
│       └── StaticAssets.java      # 静态资源白名单
├── web/
│   ├── theme.css                  # 两页共用的泰拉瑞亚主题
│   ├── common.js                  # 两页共用：存储、Toast、图片、看大图
│   ├── bg.svg / bg-cave.svg        # 地表与地下横幅（柔焦场景）
│   ├── icon.svg                    # 金铃图标
│   ├── index.html/style.css/app.js   # 提醒页
│   └── tasks.html/tasks.css/tasks.js # 周任务页
├── build.bat / build.sh
├── start.bat / start.sh
├── migrate.bat / migrate.ps1 / migrate.sh   # 一键从 v0.0-python 迁移配置与数据
└── README.md
```

横幅与图标都是手写的 SVG：用渐变叠加高斯模糊做浅景深，没有位图素材，也不再依赖外部字体。两侧的泰拉瑞亚风格小物是「字符画 + canvas」画出来的像素精灵，定义在 `common.js` 里，改一行字符就能换配色或形状。

## 9. 与 v0.0-python 的关系

`v0.0-python` 是已封存的 Python 实现，保留源码、exe 打包和自启脚本，不再新增功能。Java 版沿用其提醒页面、同步协议与数据格式，并新增周任务。

两个版本不要同时运行，否则会端口冲突并重复推送。

### 9.1 一键迁移

在 `v0.1-java` 目录执行：

- Windows：双击 `migrate.bat`，或在命令行运行 `migrate.bat --start`。批处理只是外壳，实际逻辑在同目录的 `migrate.ps1`（用系统自带的 PowerShell 5.1 运行，不需要额外安装）。
- macOS / Linux：`./migrate.sh`。

```bash
# Windows
migrate.bat
migrate.bat --start
migrate.bat --from D:\提醒箱\v0.0-python --overwrite

# macOS / Linux
./migrate.sh
./migrate.sh --start
./migrate.sh --from ../v0.0-python --overwrite
```

脚本会：

1. 把旧版与新版现有文件备份到 `backup/migrate-时间戳/`，随时可以回退；
2. 用旧版 `config.json` 覆盖（端口、Webhook、每日/每周提醒时间都沿用）；
3. 复制 `data/store.json`、`sent.json`、`tasks.json`，已存在的默认跳过，加 `--overwrite` 强制覆盖；
4. 检查端口占用，提示先关掉旧版；`--start` 只在端口空闲时启动。

浏览器里的提醒存在 IndexedDB，不需要搬：只要端口不变、浏览器不变，新版打开就能读到；第一次打开 `/tasks` 时，旧「完成记录」会自动转成周任务。换电脑或换浏览器时，再用旧版页面「导出备份」→ 新版「导入备份」：旧备份里的 `logs` 会一并转成「已提测」周任务，不用手动补录。

`--from` 可以指定任意旧版目录；旧版既没有 `config.json` 也没有 `data/` 时脚本会直接报错，避免误覆盖。Windows 下 `--from` / `-From`、`--overwrite` / `-Overwrite`、`--start` / `-Start` 都可用。

旧版不一定是 v0.0-python：如果用的是上一版 Java，把那个文件夹直接拖到 `migrate.bat`（或 `migrate.sh`）上即可；放在当前目录同级时脚本也会自动识别，同级有多个候选时会提示用 `--from` 指定。旧版目录就是当前目录时，说明数据已经在用，直接启动即可，不需要迁移。

## 10. 限制

- 交付物是可执行 JAR，运行机器需要 JDK/JRE 8+；
- 暂未提供 exe、安装包和开机自启安装器；
- 周任务的任务内容与日期暂不支持修改；备注和图片可通过「编辑」随时调整。
