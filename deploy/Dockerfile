# 构建：在仓库根目录执行 docker build -f deploy/Dockerfile -t life_sys .
FROM oven/bun:1.3.8 AS build
WORKDIR /app
COPY package.json bun.lock tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/mcp/package.json packages/mcp/
RUN bun install --frozen-lockfile
COPY apps apps
COPY packages packages
RUN bun run --cwd apps/web build

FROM oven/bun:1.3.8 AS runtime
WORKDIR /app
# 知识库（life_vault）用 git 同步，走 ssh deploy key
# 国内服务器拉 deb.debian.org 很慢：docker-compose.yml 里传 APT_MIRROR（例如腾讯云内网 http://mirrors.tencentyun.com）
ARG APT_MIRROR=
RUN if [ -n "$APT_MIRROR" ]; then sed -i "s|http://deb.debian.org|$APT_MIRROR|g" /etc/apt/sources.list.d/debian.sources; fi \
    && apt-get update && apt-get install -y --no-install-recommends git openssh-client ca-certificates \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=8787 \
    DATABASE_PATH=/data/life.db
COPY package.json bun.lock tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/mcp/package.json packages/mcp/
RUN bun install --frozen-lockfile --production
COPY apps/server apps/server
COPY packages/shared packages/shared
# 服务器端 agent 在进程内复用 MCP 工具
COPY packages/mcp packages/mcp
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p /data /home/bun/.ssh && chown -R bun:bun /data /home/bun/.ssh && chmod 700 /home/bun/.ssh
USER bun
VOLUME /data
EXPOSE 8787
CMD ["bun", "apps/server/src/index.ts"]
