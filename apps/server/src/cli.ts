// 命令行管理电脑端机器和 token：
//   bun apps/server/src/cli.ts create-machine <name>
//   bun apps/server/src/cli.ts list-machines
//   bun apps/server/src/cli.ts revoke-machine <name>
import { createMachineInput } from "@life/shared";
import { loadRootEnv, resolveDatabasePath } from "./config.ts";
import { openDatabase } from "./db/index.ts";
import { HttpError } from "./http.ts";
import { createMachine, listMachines, revokeMachine } from "./services/machines.ts";

loadRootEnv();

const [cmd, arg] = process.argv.slice(2);
const usage = `用法：
  bun apps/server/src/cli.ts create-machine <name>   新建电脑端机器，打印一次性 token
  bun apps/server/src/cli.ts list-machines           列出机器
  bun apps/server/src/cli.ts revoke-machine <name>   吊销机器的 token`;

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

const { db, sqlite } = openDatabase(resolveDatabasePath(process.env));
try {
  if (cmd === "create-machine") {
    const parsed = createMachineInput.safeParse({ name: arg });
    if (!parsed.success) fail(parsed.error.issues[0]?.message ?? usage);
    const { machine, token } = createMachine(db, parsed.data.name);
    console.log(`已创建机器 ${machine.name}（${machine.id}）`);
    console.log(`token（只显示这一次，请妥善保存）：\n${token}`);
  } else if (cmd === "list-machines") {
    for (const m of listMachines(db)) {
      console.log(`${m.name}\t${m.kind}\t最近活动：${m.lastSeenAt ?? "从未"}\t${m.id}`);
    }
  } else if (cmd === "revoke-machine") {
    if (!arg) fail(usage);
    revokeMachine(db, { name: arg });
    console.log(`已吊销 ${arg}`);
  } else {
    fail(usage);
  }
} catch (err) {
  if (err instanceof HttpError) fail(err.message);
  throw err;
} finally {
  sqlite.close();
}
