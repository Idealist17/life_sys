// 注意：本机 127.0.0.1:8787 被用户自己的 zed-rightapi-proxy.py 占用，
// 测试服务器请换端口（例如 PORT=8899），BASE_URL 不要用 8787。
// 手机尺寸下的端到端流程：登录 → 建目标 → 加累积型和习惯型子目标 → 录入记录看进度条变化
// → 四象限拖动（再用下拉框移动一次）→ 写日记 → 建决策。
//
// 用法：先构建前端并启动服务器，然后
//   APP_PASSWORD=test-pass BASE_URL=http://127.0.0.1:8899 bun apps/web/e2e/mobile-flow.ts
// 截图存到系统临时目录，结束时打印路径。用 Edge（channel: msedge）。
import { chromium, type Locator, type Page } from "playwright-core";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE_URL = (process.env.BASE_URL ?? "http://127.0.0.1:8899").replace(/\/$/, "");
const PASSWORD = process.env.APP_PASSWORD;
const HEADLESS = process.env.HEADED !== "1";
if (!PASSWORD) {
  console.error("需要环境变量 APP_PASSWORD");
  process.exit(2);
}

const shotDir = mkdtempSync(join(tmpdir(), "life-sys-e2e-"));
const stamp = Date.now().toString(36);
const GOAL = `E2E 目标 ${stamp}`;
const CUMULATIVE = `读书 ${stamp}`;
const HABIT = `跑步 ${stamp}`;
const DECISION = `E2E 决策 ${stamp}`;
const LOG = `读了 30 页 ${stamp}`;
let shotNo = 0;

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`断言失败：${msg}`);
}

async function shot(page: Page, name: string) {
  shotNo++;
  const file = join(shotDir, `${String(shotNo).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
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

async function progressOf(bar: Locator): Promise<number> {
  return Number(await bar.getAttribute("aria-valuenow"));
}

/** 等到进度条数值满足条件（react-query 失效刷新是异步的） */
async function waitProgress(page: Page, bar: Locator, pred: (v: number) => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  let v = await progressOf(bar);
  while (!pred(v)) {
    if (Date.now() > deadline) throw new Error(`断言失败：${what}（当前 ${v}%）`);
    await page.waitForTimeout(200);
    v = await progressOf(bar);
  }
  return v;
}

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: HEADLESS });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
    colorScheme: "light",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const consoleErrors: string[] = [];
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });

  try {
    // 1. 未登录访问首页 → 跳到登录
    step("登录");
    await page.goto(`${BASE_URL}/`);
    await page.getByLabel("密码").waitFor();
    assert(page.url().endsWith("/login"), `未登录应跳转到 /login，实际 ${page.url()}`);
    await page.getByLabel("密码").fill("wrong-password");
    await page.getByRole("button", { name: "登录" }).click();
    await page.getByRole("alert").waitFor();
    await page.getByLabel("密码").fill(PASSWORD!);
    await page.getByRole("button", { name: "登录" }).click();
    await page.getByRole("heading", { level: 1, name: /今日/ }).waitFor();
    await shot(page, "today");

    // 2. 建目标（默认重要、不紧急 → Q2）
    step("创建目标");
    await nav(page, "目标");
    await page.getByRole("button", { name: "新建目标" }).click();
    const createForm = page.getByRole("form", { name: "新建目标" });
    await createForm.getByLabel("标题").fill(GOAL);
    await createForm.getByLabel("描述（可选，支持 Markdown）").fill("端到端测试创建的目标");
    await createForm.getByRole("button", { name: "创建" }).click();
    const q2 = page.getByTestId("quadrant-Q2");
    await q2.getByRole("link", { name: GOAL }).waitFor();
    await shot(page, "goal-created");

    // 3. 子目标：累积型 + 习惯型
    step("添加累积型和习惯型子目标");
    await q2.getByRole("link", { name: GOAL }).click();
    await page.getByRole("heading", { level: 1, name: GOAL }).waitFor();
    const goalUrl = page.url();
    const bar = page.getByTestId("goal-progress");
    const before = await progressOf(bar);
    assert(before === 0, `新目标进度应为 0，实际 ${before}`);

    await page.getByRole("button", { name: "添加细分目标" }).click();
    let sub = page.getByRole("form", { name: "添加细分目标" });
    await sub.getByLabel(/累积型/).check();
    await sub.getByLabel("细分目标标题").fill(CUMULATIVE);
    await sub.getByLabel("目标数量").fill("100");
    await sub.getByLabel("单位").fill("页");
    await sub.getByRole("button", { name: "添加" }).click();
    await page.getByTestId("subgoal").filter({ hasText: CUMULATIVE }).waitFor();

    await page.getByRole("button", { name: "添加细分目标" }).click();
    sub = page.getByRole("form", { name: "添加细分目标" });
    await sub.getByLabel(/习惯型/).check();
    await sub.getByLabel("细分目标标题").fill(HABIT);
    await sub.getByLabel("周期").selectOption("day");
    await sub.getByLabel("每期次数").fill("1");
    await sub.getByRole("button", { name: "添加" }).click();
    await page.getByTestId("subgoal").filter({ hasText: HABIT }).waitFor();
    assert((await page.getByTestId("subgoal").count()) === 2, "应有 2 个子目标");
    await shot(page, "subgoals");

    // 4. 今日页录入累积型记录
    step("录入记录（累积 30 页）");
    await nav(page, "今日");
    const entry = page.getByRole("form", { name: "快速录入" });
    await entry.getByLabel("细分目标（可选）").selectOption({ label: `${CUMULATIVE}（累积）` });
    await entry.getByLabel("做了什么").fill(LOG);
    await entry.getByLabel("数量（页）").fill("30");
    await entry.getByLabel("用时（分钟）").fill("45");
    await entry.getByRole("button", { name: "记录" }).click();
    await page.getByTestId("today-logs").getByText(LOG).waitFor();
    // 习惯型子目标出现在每日任务里
    await page.getByRole("button", { name: `打卡：${HABIT}` }).waitFor();
    await shot(page, "log-recorded");

    // 5. 回到目标详情，进度条应该变了
    step("检查进度条变化");
    await page.goto(goalUrl);
    await page.getByRole("heading", { level: 1, name: GOAL }).waitFor();
    const after = await waitProgress(page, bar, (v) => v > before, "录入记录后大目标进度应增加");
    const cumBar = page.getByRole("progressbar", { name: `${CUMULATIVE} 进度` });
    const cumP = await progressOf(cumBar);
    assert(cumP === 30, `累积子目标应为 30%，实际 ${cumP}%`);
    await page.getByText("30 / 100 页").waitFor();
    console.log(`  大目标进度 ${before}% → ${after}%，累积子目标 ${cumP}%`);
    await shot(page, "progress-changed");

    // 6. 四象限：拖动 Q2 → Q1
    step("拖动目标到 Q1");
    await nav(page, "目标");
    const handle = q2.getByRole("button", { name: `拖动「${GOAL}」到其他象限` });
    await handle.waitFor();
    const q1 = page.getByTestId("quadrant-Q1");
    // 已有很多目标时手柄可能在视口底部，拖动一开始 dnd-kit 会贴边自动滚动，
    // 所以不能按起始时算好的坐标放下：每一步重新量 Q1，指针真正落在 Q1 里面才松手
    await handle.scrollIntoViewIfNeeded();
    const hb = await handle.boundingBox();
    assert(hb, "找不到拖动手柄");
    const viewH = page.viewportSize()!.height;
    const px = hb.x + hb.width / 2;
    let py = hb.y + hb.height / 2;
    await page.mouse.move(px, py);
    await page.mouse.down();
    py -= 10;
    await page.mouse.move(px, py, { steps: 3 }); // 越过 5px 激活距离
    let landed = false;
    for (let i = 0; i < 30 && !landed; i++) {
      const tb = await q1.boundingBox();
      assert(tb, "找不到 Q1");
      // Q1 在视口外时把指针推到顶边附近，让自动滚动把它带进来
      const want = Math.min(Math.max(tb.y + tb.height / 2, 60), viewH - 60);
      await page.mouse.move(tb.x + tb.width / 2, want, { steps: 8 });
      py = want;
      await page.waitForTimeout(150);
      const now = await q1.boundingBox();
      landed = !!now && py > now.y + 10 && py < now.y + now.height - 10;
    }
    assert(landed, "拖动时指针没能落进 Q1");
    await page.waitForTimeout(150);
    await page.mouse.up();
    await q1.getByRole("link", { name: GOAL }).waitFor();
    assert((await q2.getByRole("link", { name: GOAL }).count()) === 0, "拖动后 Q2 不应再有该目标");
    // 刷新后仍在 Q1（确认服务器已保存）
    await page.reload();
    await page.getByTestId("quadrant-Q1").getByRole("link", { name: GOAL }).waitFor();
    await shot(page, "dragged-to-q1");

    // 7. 键盘可用的替代方式：下拉框移到 Q4
    step("用“移到象限”下拉框移到 Q4");
    await page.getByLabel(`把「${GOAL}」移到象限`).selectOption("Q4");
    await page.getByTestId("quadrant-Q4").getByRole("link", { name: GOAL }).waitFor();
    await page.getByRole("status").filter({ hasText: "Q4" }).waitFor();

    // 8. 写日记
    step("写日记");
    await nav(page, "日记");
    await page.getByRole("button", { name: "写日记" }).click();
    const jf = page.getByRole("form", { name: "写日记" });
    await jf.getByRole("button", { name: "心情 7 分" }).click();
    await jf.getByRole("button", { name: "精力 6 分" }).click();
    await jf.getByLabel("内容（支持 Markdown）").fill(`今天跑了 E2E 测试 ${stamp}`);
    await jf.getByLabel("标签").fill("测试 e2e");
    await jf.getByRole("button", { name: "保存" }).click();
    await page.getByTestId("journal-list").getByText(`今天跑了 E2E 测试 ${stamp}`).waitFor();
    const chartDesc = await page.getByTestId("mood-chart").locator("desc").textContent();
    assert(chartDesc?.includes("心情"), `图表应有文字摘要，实际：${chartDesc}`);
    await shot(page, "journal");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(page, "journal-dark");
    await page.emulateMedia({ colorScheme: "light" });

    // 9. 建决策
    step("创建决策");
    await nav(page, "决策");
    await page.getByRole("button", { name: "新建决策" }).click();
    const df = page.getByRole("form", { name: "新建决策" });
    await df.getByLabel("要决定什么").fill(DECISION);
    await df.getByLabel("背景（支持 Markdown）").fill("## 背景\n\n- 端到端测试\n- **加粗**");
    await df.getByLabel("选项 1", { exact: true }).fill("方案 A");
    await df.getByLabel("选项 2", { exact: true }).fill("方案 B");
    await df.getByLabel(GOAL).check();
    await df.getByRole("button", { name: "创建" }).click();
    await page.getByRole("heading", { level: 1, name: DECISION }).waitFor();
    await page.getByRole("heading", { name: "背景" }).waitFor(); // markdown 渲染
    await page.getByRole("link", { name: GOAL }).waitFor();
    // 多模型咨询：没配置模型时应给出中文提示（有模型时会生成意见）
    await page.getByRole("button", { name: "多模型咨询" }).click();
    await page
      .getByRole("alert")
      .or(page.getByTestId("opinions"))
      .first()
      .waitFor({ timeout: 90_000 });
    await shot(page, "decision");

    await nav(page, "决策");
    await page.getByTestId("decision-list").getByText(DECISION).waitFor();

    const realErrors = consoleErrors.filter((e) => !/status of 40[01]/.test(e));
    if (realErrors.length) console.warn(`页面控制台错误：\n  ${realErrors.join("\n  ")}`);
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
