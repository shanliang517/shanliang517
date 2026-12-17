# 提醒箱 Docker 镜像
# ------------------------------------------------------------
# 只需要 Python 标准库，不用 pip 安装任何依赖。
# 构建：docker compose build
# 启动：docker compose up -d（或双击项目根目录的「启动Docker版.bat」）

FROM python:3.12-slim

# 容器默认是 UTC，安装 tzdata 后 TZ 才会生效，
# 否则推送到企业微信的时间、日志时间都会比北京时间慢 8 小时。
ENV TZ=Asia/Shanghai
# 让 apt 安装 tzdata 时不要停下来等用户选择时区
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get install -y --no-install-recommends tzdata \
    && rm -rf /var/lib/apt/lists/*

# 日志不缓冲：docker compose logs 能立刻看到输出
ENV PYTHONUNBUFFERED=1

WORKDIR /app

# 只复制运行需要的文件；config.json 和 data/ 由 compose 挂载进容器，
# 这样配置和提醒数据都保存在 Windows 本机，删掉容器也不会丢。
COPY start.py ./
COPY server ./server
COPY web ./web

# 容器内监听端口（对外由 compose 映射到 Windows 的 127.0.0.1:8765）
EXPOSE 8765

CMD ["python", "start.py"]
