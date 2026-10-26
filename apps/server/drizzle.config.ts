// 生成迁移：在 apps/server 下 `bun run db:generate`（只读 schema，不连数据库）
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
