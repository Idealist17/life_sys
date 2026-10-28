// 注意：本机 127.0.0.1:8787 被用户自己的 zed-rightapi-proxy.py 占用，
// 测试服务器请换端口（例如 PORT=8899），BASE_URL 不要用 8787。
// 第二条端到端流程（手机尺寸），补 mobile-flow.ts 没覆盖的交互：
// 今日的习惯打卡和一次性勾选、记录编辑/删除（进度回退）、累积型调整进度和撤销、
// 四象限键盘拖动、设置页（机器 token 创建/使用/吊销、原则文档、隐私开关、导出、退出登录）。
//
// 用法：先构建前端并启动服务器，然后
//   APP_PASSWORD=test-pass BASE_URL=http://127.0.0.1:8899 bun apps/web/e2e/settings-flow.ts
import { chromium, type Locator, type Page } from "playwright-core";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE_URL = (process.env.BASE_URL ?? "http://127.0.0.1:8899").replace(/\/$/, "");
const PASSWORD = process.env.APP_PASSWORD;
const HEADLESS = process.env.HEADED !== "1";
if (!PASSWORD) {
  console.error("需要环境变量 APP_PASSWORD");
  process.exit(2);
}

const shotDir = mkdtempSync(join(tmpdir(), "life-sys-e2e-settings-"));
const stamp = Date.now().toString(36);
const GOAL = `设置流程目标 ${stamp}`;
const CUMULATIVE = `写作 ${stamp}`;
const HABIT = `冥想 ${stamp}`;
const ONCE = `交报告 ${stamp}`;
const MACHINE = `e2e-${stamp}`;
let shotNo = 0;

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`断言失败：${msg}`);
}

async function shot(page: Page, name: string) {
  shotNo++;
  await page.screenshot({ path: join(shotDir, `${String(shotNo).padStart(2, "0")}-${name}.png`), fullPage: true });
}

function step(name: string) {
  console.log(`· ${name}`);
}

/** 底部标签栏导航（桌面侧边栏在手机尺寸下是隐藏的，getByRole 会自动跳过）；不在底栏上的先点「更多」 */
async function nav(page: Page, label: string) {
  const bar = page.getByRole("navigation", { name: "主导航" });
  const more = bar.getByRole("button", { name: "更多" });
  await more.waitFor();
  const link = bar.getByRole("link", { name: label, exact: true });
  if (!(await link.isVisible())) await more.click();
  await link.click();
}

/** 等到进度条的 aria-valuenow 等于期望值 */
async function expectProgress(page: Page, bar: Locator, want: number, what: string) {
  const deadline = Date.now() + 10_000;
  let v = Number(await bar.getAttribute("aria-valuenow"));
  while (v !== want) {
    if (Date.now() > deadline) throw new Error(`断言失败：${what}应为 ${want}%，实际 ${v}%`);
    await page.waitForTimeout(150);
    v = Number(await bar.getAttribute("aria-valuenow"));
  }
}

async function apiMe(token: string): Promise<{ status: number; name?: string }> {
  const res = await fetch(`${BASE_URL}/api/me`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) return { status: res.status };
  const body = (await res.json()) as { machine: { name: string } };
  return { status: res.status, name: body.machine.name };
}

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: HEADLESS });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
    acceptDownloads: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  // 删除、吊销等操作有 confirm 对话框，一律确认
  page.on("dialog", (d) => void d.accept());
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  try {
    step("登录并通过 API 准备数据");
    await page.goto(`${BASE_URL}/login`);
    await page.getByLabel("密码").fill(PASSWORD!);
    await page.getByRole("button", { name: "登录" }).click();
    await page.getByRole("heading", { level: 1, name: /今日/ }).waitFor();

    const req = page.request;
    const me = (await (await req.get(`${BASE_URL}/api/me`)).json()) as { today: string };
    const post = async (path: string, data: unknown) => {
      const res = await req.post(`${BASE_URL}/api${path}`, { data });
      assert(res.ok(), `POST ${path} 失败：${res.status()} ${await res.text()}`);
      return (await res.json()) as { id: string };
    };
    const parent = await post("/goals", { title: GOAL, important: true, urgent: false });
    await post("/goals", { parentId: parent.id, title: CUMULATIVE, kind: "cumulative", targetValue: 100, unit: "字" });
    await post("/goals", { parentId: parent.id, title: HABIT, kind: "habit", targetCount: 1, period: "day", startDate: me.today });
    await post("/goals", { parentId: parent.id, title: ONCE, kind: "one_time", plannedDate: me.today });
    const goalUrl = `${BASE_URL}/goals/${parent.id}`;

    // ---------- 今日：打卡和勾选 ----------
    step("今日：习惯打卡、一次性勾选");
    await page.reload();
    const habitTask = page.getByTestId("task").filter({ hasText: HABIT });
    const onceTask = page.getByTestId("task").filter({ hasText: ONCE });
    assert((await habitTask.getAttribute("data-done")) === "false", "习惯任务初始应未完成");
    await page.getByRole("button", { name: `打卡：${HABIT}` }).click();
    await page.getByTestId("task").filter({ hasText: HABIT }).and(page.locator('[data-done="true"]')).waitFor();
    await habitTask.getByText("今天 1/1").waitFor();
    await habitTask.getByRole("button", { name: `打卡：${HABIT}` }).filter({ hasText: "再打一次" }).waitFor();

    const onceBox = page.getByRole("checkbox", { name: ONCE });
    assert(!(await onceBox.isChecked()), "一次性任务初始应未勾选");
    await onceBox.check();
    await page.getByTestId("task").filter({ hasText: ONCE }).and(page.locator('[data-done="true"]')).waitFor();
    assert(await onceBox.isChecked(), "勾选后应保持勾选");
    assert(await onceBox.isDisabled(), "完成后勾选框应不可再点");
    assert((await onceTask.getAttribute("data-done")) === "true", "一次性任务应已完成");
    await shot(page, "today-checked");

    await page.goto(goalUrl);
    const parentBar = page.getByTestId("goal-progress");
    const cumBar = page.getByRole("progressbar", { name: `${CUMULATIVE} 进度`, exact: true });
    const habitCard = page.getByTestId("subgoal").filter({ hasText: HABIT });
    // 没有结束日、父目标也没有截止日期：进度条是完成度 0，遵守率单独显示，不把父目标打成 100%
    await expectProgress(page, page.getByRole("progressbar", { name: `${HABIT} 完成度`, exact: true }), 0, "习惯子目标完成度");
    await habitCard.getByText("遵守率 100%").waitFor();
    await expectProgress(page, page.getByRole("progressbar", { name: `${ONCE} 进度`, exact: true }), 100, "一次性子目标");
    await habitCard.getByText("连续 1 天").waitFor();
    await expectProgress(page, parentBar, 50, "打卡+勾选后大目标");

    // ---------- 记录：录入、编辑、删除 ----------
    step("记录：录入 20 → 编辑成 40 → 删除后回到 0");
    await nav(page, "今日");
    const entry = page.getByRole("form", { name: "快速录入" });
    const LOG = `写了一段 ${stamp}`;
    await entry.getByLabel("细分目标（可选）").selectOption({ label: `${CUMULATIVE}（累积）` });
    await entry.getByLabel("做了什么").fill(LOG);
    await entry.getByLabel("数量（字）").fill("20");
    await entry.getByRole("button", { name: "记录" }).click();
    await page.getByTestId("today-logs").getByText(LOG).waitFor();

    await page.goto(goalUrl);
    await expectProgress(page, cumBar, 20, "录入 20 后累积子目标");
    await page.getByRole("button", { name: `编辑记录：${LOG}` }).click();
    const editForm = page.getByRole("form", { name: "编辑记录" });
    await editForm.getByLabel("数量").fill("40");
    await editForm.getByRole("button", { name: "保存" }).click();
    await expectProgress(page, cumBar, 40, "编辑成 40 后累积子目标");
    await page.getByText("40 / 100 字").waitFor();
    await page.getByRole("button", { name: `删除记录：${LOG}` }).click();
    await expectProgress(page, cumBar, 0, "删除记录后累积子目标");
    await page.getByText("0 / 100 字").waitFor();
    assert((await page.getByRole("button", { name: `删除记录：${LOG}` }).count()) === 0, "记录应已删除");

    // ---------- 调整进度和撤销 ----------
    step("调整进度 +25，再撤销");
    const REASON = `补录纸质稿 ${stamp}`;
    await page.getByRole("button", { name: `调整进度：${CUMULATIVE}` }).click();
    const adj = page.getByRole("form", { name: `调整「${CUMULATIVE}」的进度` });
    await adj.getByRole("button", { name: "确认调整" }).click();
    await adj.getByRole("alert").filter({ hasText: "请填写数字" }).waitFor(); // 前端校验
    await adj.getByLabel("增减量（负数为减少）").fill("25");
    await adj.getByRole("button", { name: "确认调整" }).click();
    await adj.getByRole("alert").filter({ hasText: "请写明调整理由" }).waitFor(); // 理由必填
    await adj.getByLabel("理由（必填）").fill(REASON);
    await adj.getByRole("button", { name: "确认调整" }).click();
    await expectProgress(page, cumBar, 25, "调整 +25 后累积子目标");
    await page.getByText("25 / 100 字").waitFor();
    const ev = page.locator("#events li").filter({ hasText: REASON });
    await ev.getByText("当前数值 0 → 25").waitFor();
    await shot(page, "adjusted");
    await ev.getByRole("button", { name: /^撤销/ }).click();
    await expectProgress(page, cumBar, 0, "撤销后累积子目标");
    await page.getByText("0 / 100 字").waitFor();
    await ev.getByText(/已于 .* 撤销/).waitFor();
    assert((await ev.getByRole("button", { name: /^撤销/ }).count()) === 0, "撤销后不应再有撤销按钮");

    // ---------- 四象限键盘拖动 ----------
    step("键盘拖动：Q2 → Q1（空格拿起、方向键、空格放下）");
    await nav(page, "目标");
    const q1 = page.getByTestId("quadrant-Q1");
    const q2 = page.getByTestId("quadrant-Q2");
    const handle = q2.getByRole("button", { name: `拖动「${GOAL}」到其他象限` });
    await handle.focus();
    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(250);
    await page.keyboard.press("Space");
    await q1.getByRole("link", { name: GOAL }).waitFor();
    await page.reload();
    await page.getByTestId("quadrant-Q1").getByRole("link", { name: GOAL }).waitFor();
    // 再往下移回 Q2，确认反方向也能用
    await page.getByTestId("quadrant-Q1").getByRole("button", { name: `拖动「${GOAL}」到其他象限` }).focus();
    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(250);
    await page.keyboard.press("Space");
    await page.getByTestId("quadrant-Q2").getByRole("link", { name: GOAL }).waitFor();
    await shot(page, "keyboard-drag");

    // ---------- 设置：机器 token ----------
    step("设置：创建机器，用 token 调 /api/me，吊销后 401");
    await nav(page, "设置");
    const addMachine = page.getByRole("form", { name: "添加机器" });
    await addMachine.getByLabel("机器名").fill("bad name!");
    await addMachine.getByRole("button", { name: "生成 token" }).click();
    await addMachine.locator("..").getByRole("alert").waitFor();
    await addMachine.getByLabel("机器名").fill(MACHINE);
    await addMachine.getByRole("button", { name: "生成 token" }).click();
    const tokenInput = page.getByTestId("machine-token");
    await tokenInput.waitFor();
    const token = await tokenInput.inputValue();
    assert(token.length >= 32, `token 太短：${token.length}`);
    const ok = await apiMe(token);
    assert(ok.status === 200 && ok.name === MACHINE, `用新 token 调 /api/me 应返回 ${MACHINE}，实际 ${JSON.stringify(ok)}`);
    await shot(page, "token-once");
    await page.getByRole("button", { name: "我已保存，关闭" }).click();
    assert((await tokenInput.count()) === 0, "关闭后不应再显示 token");
    await page.reload();
    await page.getByRole("button", { name: `吊销 ${MACHINE} 的 token` }).waitFor();
    assert((await page.getByTestId("machine-token").count()) === 0, "刷新后不应再显示 token");

    await page.getByRole("button", { name: `吊销 ${MACHINE} 的 token` }).click();
    await page.getByRole("button", { name: `吊销 ${MACHINE} 的 token` }).waitFor({ state: "detached" });
    const revoked = await apiMe(token);
    assert(revoked.status === 401, `吊销后 token 应 401，实际 ${revoked.status}`);

    // ---------- 设置：原则文档 ----------
    step("设置：编辑个人原则，刷新后仍在");
    const principles = page.locator("#doc-principles");
    const DOC = `# 我的原则\n\n- 先做重要的事 ${stamp}\n- 不熬夜`;
    await principles.getByLabel("个人原则（Markdown）").fill(DOC);
    await principles.getByRole("button", { name: "保存" }).click();
    await principles.getByRole("status").filter({ hasText: "已保存" }).waitFor();
    await principles.getByRole("button", { name: "预览" }).click();
    await principles.getByRole("heading", { name: "我的原则" }).waitFor();
    await page.reload();
    const reloaded = await page.locator("#doc-principles").getByLabel("个人原则（Markdown）").inputValue();
    assert(reloaded === DOC, `刷新后原则文档应保持，实际：${JSON.stringify(reloaded)}`);

    // ---------- 设置：隐私开关 ----------
    step("设置：隐私开关切换并持久化");
    const sw = () => page.getByRole("switch", { name: /日记允许发送给服务器端模型/ });
    assert((await sw().getAttribute("aria-checked")) === "false", "隐私开关默认应关闭");
    await sw().click();
    await page.locator('[role="switch"][aria-checked="true"]').waitFor();
    await page.getByText("（已开启）").waitFor();
    await page.reload();
    await sw().waitFor();
    assert((await sw().getAttribute("aria-checked")) === "true", "刷新后隐私开关应保持开启");
    await sw().click(); // 恢复默认
    await page.locator('[role="switch"][aria-checked="false"]').waitFor();
    const settings = (await (await req.get(`${BASE_URL}/api/settings`)).json()) as { journalToLlm: boolean };
    assert(settings.journalToLlm === false, "关回去后服务器上应为 false");
    await shot(page, "settings");

    // ---------- 设置：导出 ----------
    step("设置：导出 JSON");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "导出全部数据（JSON）" }).click(),
    ]);
    assert(download.suggestedFilename().endsWith(".json"), `导出文件名应为 .json：${download.suggestedFilename()}`);
    const file = await download.path();
    const data = JSON.parse(readFileSync(file, "utf8")) as { version: number; goals: { title: string }[] };
    assert(data.version === 1, "导出 version 应为 1");
    assert(data.goals.some((g) => g.title === GOAL), "导出数据里应有本次创建的目标");

    // ---------- 退出登录 ----------
    step("退出登录");
    await page.getByRole("button", { name: "退出登录" }).click();
    await page.waitForURL(/\/login$/);
    await page.goto(`${BASE_URL}/settings`);
    await page.getByLabel("密码").waitFor();
    assert(page.url().endsWith("/login"), `退出后访问设置应回到登录页，实际 ${page.url()}`);
    const after = await req.get(`${BASE_URL}/api/me`);
    assert(after.status() === 401, `退出后 /api/me 应 401，实际 ${after.status()}`);

    if (pageErrors.length) console.warn(`页面错误：\n  ${pageErrors.join("\n  ")}`);
    console.log(`\n全部通过。截图：${shotDir}`);
  } catch (err) {
    await shot(page, "failure").catch(() => {});
    console.error(`\n失败：${err instanceof Error ? err.message : err}`);
    console.error(`截图：${shotDir}`);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

await main();
