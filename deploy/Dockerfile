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
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p /data && chown bun:bun /data
USER bun
VOLUME /data
EXPOSE 8787
CMD ["bun", "apps/server/src/index.ts"]
