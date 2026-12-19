# 提醒箱 v0.1（Java 版）

这是提醒箱的 Java 实现：原生网页负责录入和展示，本地 Java 服务负责托管页面、保存同步数据，并在页面关闭后继续检查到期提醒、推送到企业微信群机器人。

后端只使用 JDK 标准库和 JDK 自带的 `com.sun.net.httpserver`，不使用 Spring、Maven 或任何第三方依赖。`web/` 从 `v0.0-python/web` 原样复制，页面功能不变。

## 1. 环境要求

- JDK 8 或更新版本，需同时提供 `java`、`javac`、`jar` 命令；
- Chrome、Edge、Firefox 等现代浏览器；
- 企业微信群机器人 Webhook（可选，不配置也能使用网页和本地同步）。

构建脚本使用 `javac -source 1.8 -target 1.8`，生成的 class 文件面向 Java 8（字节码 major 52），JDK 8 自己也能构建。输入流读取、进程启动和 `jar cfe` 均使用 Java 8 可用写法；当前开发环境使用 OpenJDK 25 构建验证。

## 2. 构建与运行

### Linux / macOS

```bash
chmod +x build.sh start.sh
./start.sh
```

`start.sh` 会先重新构建，再启动服务。只构建时运行：

```bash
./build.sh
```

### Windows

双击 `start.bat`，或在命令提示符中执行：

```bat
start.bat
```

只构建时执行 `build.bat`。两个 bat 文件均为 ASCII 文本和 CRLF 换行。

### 直接运行 jar

在本目录执行：

```bash
java -jar build/ReminderBox.jar
```

启动后默认自动打开系统浏览器，地址为 <http://127.0.0.1:8765>。不希望打开浏览器时：

```bash
java -jar build/ReminderBox.jar --no-browser
# 或让启动脚本透传参数
./start.sh --no-browser
```

按 `Ctrl+C` 停止服务。直接运行 jar 时，`config.json` 和 `data/` 创建在**当前工作目录**；推荐从本目录启动。网页资源在 jar 内部，不依赖外置 `web/` 目录。

## 3. 配置

首次启动生成 `config.json`：

```json
{
  "port": 8765,
  "webhook_url": "",
  "interval_seconds": 15,
  "weekly_summary": {
    "enabled": true,
    "weekday": 2,
    "time": "09:30"
  }
}
```

| 字段 | 默认值 | 说明 |
|---|---:|---|
| `port` | `8765` | 本地 HTTP 端口，仅绑定 `127.0.0.1` |
| `webhook_url` | 空字符串 | 企业微信群机器人地址；留空则不发企微消息 |
| `interval_seconds` | `15` | 后台扫描间隔，运行时最小按 5 秒处理 |
| `weekly_summary.enabled` | `true` | 是否启用周总结 |
| `weekly_summary.weekday` | `2` | 1～7 分别表示周一至周日 |
| `weekly_summary.time` | `09:30` | 24 小时制，到点后的第一轮检查触发 |

修改配置后需重启服务。已有配置缺少字段时使用默认值；配置损坏会写日志，并临时使用默认值，不自动覆盖原文件。

企业微信配置方法：群设置 → 群机器人 → 添加机器人 → 复制 Webhook，填入 `webhook_url` 后重启。Webhook 属于凭据，请勿分享或提交到公开仓库。

## 4. 数据文件

| 文件 | 用途 |
|---|---|
| `data/store.json` | 保存页面同步的 `items`、`records` 和同步时间 |
| `data/sent.json` | 保存提醒及周总结的已发送键，重启后仍防重 |
| `data/service.log` | 运行与错误日志；超过 1 MB 轮转为 `service.log.1` |

同步采用整体替换：浏览器中的提醒列表是准本，新增、修改、删除都会通过下一次同步覆盖服务端副本。`records` 省略或为 `null` 时保留已有工作记录，以兼容旧页面。

## 5. HTTP API

服务只监听回环地址。所有响应带 `Cache-Control: no-store` 和 CORS 头，支持 `OPTIONS` 预检。

### 静态页面

| 方法 | 路径 | 内容 |
|---|---|---|
| GET | `/`、`/index.html` | 提醒箱页面 |
| GET | `/style.css` | 页面样式 |
| GET | `/app.js` | 页面逻辑 |
| GET | `/icon.svg` | SVG 图标 |

这些文件通过 classpath 读取并打入 jar，而不是从任意文件路径读取。

### GET /api/health

```json
{"ok":true,"webhook":false,"count":2}
```

- `ok`：服务正常；
- `webhook`：是否配置了非空 Webhook；
- `count`：当前服务端保存的提醒数。

### POST /api/sync

请求示例：

```json
{
  "items": [
    {
      "id": "lq3k9a2f",
      "text": "下班前关闭 bug #1234",
      "dueAt": 1766047200000,
      "done": false,
      "images": ["data:image/jpeg;base64,..."]
    }
  ],
  "records": [
    {
      "id": "ab12cd3e",
      "text": "修复订单页金额精度问题",
      "doneAt": 1766047200000,
      "doneNote": "补充了边界用例",
      "tested": true,
      "images": []
    }
  ]
}
```

成功响应：

```json
{"ok":true,"count":1}
```

`dueAt`、`doneAt` 都是本地时间对应的 Unix 毫秒时间戳。`items`、`records` 必须是对象数组；非法 JSON、错误类型或非法数组元素返回 HTTP 400。保存失败返回 HTTP 500。

## 6. 推送规则

### 到期提醒

1. 每隔 `interval_seconds` 扫描一次未完成且 `dueAt <= 当前时间` 的提醒；
2. 使用 `id@dueAt` 去重，只有企微文本和图片流程成功后才写入该键；
3. 先发送 markdown 文本，再发送最多前三张图片；
4. 图片从 dataURL 解码，按企微要求提交原始字节的 base64 和 MD5；单张超过 2 MB、dataURL 或 base64 非法时跳过；
5. 检查企微 HTTP 状态和响应 JSON 的 `errcode`，业务失败会在下一轮重试并写日志。

### 每周总结

- 默认周二 09:30 后第一轮检查触发；
- 统计上周一 00:00（含）至本周一 00:00（不含）的 `records`，按完成时间正序排列；
- markdown 包含每条内容、完成日期、`doneNote` 备注和 `tested` 对应的 `【已提测】`；
- 工作记录图片每条最多三张、整周最多九张；
- 使用 `weekly@上周一日期` 防重；
- 上周无记录时不推送，记录日志并标记该周已处理，避免反复判断。

不要同时运行 Python 版与 Java 版，否则同一提醒可能被两个服务分别推送。

## 7. 源码结构

```text
v0.1-java/
├── src/main/java/com/reminderbox/
│   ├── Main.java       # 启动、浏览器打开、退出钩子
│   ├── Config.java     # 默认配置、字段补全、路径
│   ├── Store.java      # 线程安全数据仓库、防重记录
│   ├── Json.java       # 自研 JSON 解析器与序列化器
│   ├── JsonFile.java   # UTF-8 读写与临时文件原子替换
│   ├── HttpApi.java    # 静态资源、CORS、health/sync API
│   ├── WeCom.java      # 企微 markdown、图片、errcode 检查
│   ├── Scheduler.java  # 到期扫描与周总结调度
│   └── Log.java        # 控制台/文件日志及轮转
├── web/                # 从 Python 封存版原样复制的前端
├── build.sh / build.bat
├── start.sh / start.bat
└── README.md
```

构建产物为 `build/ReminderBox.jar`，同时包含 class 文件和 `web/` 资源。

## 8. 与 Python 封存版的关系

`v0.0-python` 是保留的 Python 封存版，本次 Java 实现不修改它。Java 版沿用其前端、同步协议、数据字段、提醒去重键和周总结格式，便于对照与迁移；但两个版本不会自动合并运行数据，也不应同时运行。

本版没有新增 Python 版的 exe/Inno Setup 打包和开机自启安装功能；跨平台交付物是可执行 jar，运行机器需要安装 JDK 8+。
