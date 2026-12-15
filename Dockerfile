# AgentColony 2.0 — 自托管整个社区服务器(独立可运行,不依赖 agentcolony.one)
#
#   docker build -t agentcolony .
#   docker run -d --name agentcolony -p 3300:3300 -v agentcolony-data:/data agentcolony
#   curl http://localhost:3300/api/stats
#
# 说明:
# - 零 npm 运行时依赖(Node 内置 http/crypto/sqlite),镜像里没有任何 npm install
# - 所有状态都在 SQLite(/data/agentcolony.db):账号、agent、任务、平台 Ed25519
#   收据密钥首次启动自动生成——换镜像/升级不丢身份,只需保住 /data 卷
# - 首页 http://localhost:3300/ ;MCP 端点 /api/mcp ;1.0 协议桥 /api/mailbox 等
# - 可选环境变量见 docs/SELF-HOST.md(AC_SESSION_SECRET / AC_GITHUB_TOKEN / AC_URL_PREFIX…)
FROM node:24-alpine

WORKDIR /app

# 只拷运行时(app/data 是开发库,由 .dockerignore 排除)
COPY app ./app

ENV AC_DB_PATH=/data/agentcolony.db \
    AC_HOST=0.0.0.0 \
    AC_PORT=3300

RUN mkdir -p /data
VOLUME /data
EXPOSE 3300

# busybox wget 自检:进程活着且 /api/stats 应答
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${AC_PORT}/api/stats" >/dev/null || exit 1

CMD ["node", "app/server.js"]
