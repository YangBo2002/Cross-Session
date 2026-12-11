import assert from "node:assert/strict";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { chromium } from "playwright";
import { unzipSync, strFromU8 } from "fflate";
import { createLocalServer, createShareServer } from "../dist/node/server.js";
import { ShareStore } from "../dist/node/share.js";
import { SourceIndex } from "../dist/node/sources/index.js";
import { makeFixtures } from "./fixtures.mjs";

async function start(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

const stop = (server) => server.listening ? new Promise((resolve) => server.close(resolve)) : Promise.resolve();

async function checkMessageSides(transcript) {
  const bounds = await transcript.boundingBox();
  const user = await transcript.locator(".message.user").first().boundingBox();
  const assistant = await transcript.locator(".message.assistant").first().boundingBox();
  assert.ok(Math.abs(assistant.x - bounds.x) < 2);
  assert.ok(Math.abs(user.x + user.width - bounds.x - bounds.width) < 2);
  assert.ok(user.x > assistant.x && assistant.x + assistant.width < user.x + user.width);
  assert.ok(user.y < assistant.y);
}

async function checkMessageMarkdown(transcript) {
  const reply = transcript.locator(".message.assistant");
  await reply.getByRole("heading", { name: "重试结果" }).waitFor();
  await reply.getByRole("columnheader", { name: "场景" }).waitFor();
  await reply.getByRole("table").getByRole("img", { name: "故障构图" }).waitFor();
  assert.equal(await reply.locator("strong").textContent(), "重试已验证");
  assert.equal(await reply.locator("del").textContent(), "无限重试");
  assert.equal(await reply.locator(".task-list-item input:checked:disabled").count(), 1);
  assert.equal(await reply.locator(".task-list-item input:not(:checked):disabled").count(), 1);
  assert.equal(await reply.locator("pre .hljs-keyword").textContent(), "const");
  assert.equal(await reply.getByRole("link", { name: "https://example.org/cross-session" }).count(), 1);
  assert.deepEqual(await transcript.locator("[data-footnote-ref]").evaluateAll((links) => links.map((link) => {
    const note = document.getElementById(link.hash.slice(1));
    const label = document.getElementById(link.getAttribute("aria-describedby"));
    const message = link.closest(".message");
    return [message.contains(note), message.contains(label), note?.querySelector("p")?.firstChild?.textContent.trim()];
  })), [[true, true, "用户记录。"], [true, true, "助手记录。"]]);
}

test("browser can publish to a mounted path and view and download in a separate context", { timeout: 45_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "cross-session-browser-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { roots } = await makeFixtures(root, { images: true });
  const longHistory = [{ type: "session_meta", payload: { id: "quick-pages", title: "快速选择分页样本" } }];
  function appendMessage(role, id, text) {
    longHistory.push({ type: "response_item", payload: {
      type: "message", role, id, content: [{ type: role === "user" ? "input_text" : "output_text", text }],
    } });
  }
  for (let query = 1; query <= 65; query++) {
    appendMessage("user", `q-${query}`, `分页提问 ${query}。` + (query === 1 ? "完整内容".repeat(90) + "提问末尾标记" : ""));
    for (let reply = 1; reply <= (query === 1 ? 19 : 1); reply++) {
      appendMessage("assistant", `a-${query}-${reply}`, `分页回复 ${query}-${reply}。`);
    }
  }
  await writeFile(join(root, "codex", "rollout-quick-pages.jsonl"), longHistory.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  const store = new ShareStore(join(root, "shares"));
  await store.initialize();
  let shareUrl;
  const server = createShareServer(store, () => shareUrl);
  const shareOrigin = await start(server);
  shareUrl = shareOrigin + "/crosssession";
  t.after(() => stop(server));
  const redirect = await fetch(shareUrl + "?from=test", { redirect: "manual" });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get("location"), "/crosssession/?from=test");
  assert.equal((await fetch(shareUrl + "/")).status, 200);
  assert.equal((await fetch(shareUrl + "-other/")).status, 404);
  assert.equal((await fetch(shareOrigin + "/api/shares/unknown")).status, 404);

  const index = new SourceIndex(undefined, roots, false);
  const local = createLocalServer(index, shareUrl);
  const browserUrl = await start(local);
  t.after(() => stop(local));
  const chrome = process.env.CHROME_PATH || (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "");
  const executablePath = chrome && await access(chrome).then(() => chrome).catch(() => undefined) || undefined;
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const sender = await browser.newContext({ viewport: { width: 1340, height: 900 } });
  const page = await sender.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(browserUrl);
  const search = page.getByRole("searchbox", { name: "搜索会话" });
  await search.waitFor({ timeout: 8000 }).catch((error) => {
    if (pageErrors.length) throw new Error(pageErrors.join("\n"), { cause: error });
    throw error;
  });
  await search.fill("快速选择分页样本");
  await page.getByRole("button", { name: /快速选择分页样本/ }).click();
  await page.getByRole("button", { name: "全选本会话", exact: true }).click();
  await page.getByRole("button", { name: "快速选择", exact: true }).click();
  const many = page.getByRole("dialog", { name: "快速选择", exact: true });
  const queryPaging = many.getByRole("navigation", { name: "提问分页", exact: true });
  await queryPaging.getByText("共 65 条提问 · 第 1 / 3 页", { exact: true }).waitFor();
  assert.equal(await many.locator(".quick-query").count(), 24);
  assert.equal(await many.locator(".message").count(), 0);
  const longPrompt = many.locator(".quick-query").first();
  assert.equal(await longPrompt.getByText("提问末尾标记").count(), 0);
  await longPrompt.getByRole("button", { name: "查看完整提问", exact: true }).click();
  await longPrompt.getByText("提问末尾标记").waitFor();
  await longPrompt.locator("summary").click();
  await longPrompt.getByText("分页回复 1-1。", { exact: true }).waitFor();
  assert.equal(await many.locator(".message.assistant").count(), 8);
  await longPrompt.getByRole("navigation", { name: "回复分页", exact: true }).getByRole("button", { name: "下一页" }).click();
  await longPrompt.getByText("分页回复 1-9。", { exact: true }).waitFor();
  assert.equal(await many.getByText("分页回复 1-1。", { exact: true }).count(), 0);
  await queryPaging.getByRole("button", { name: "下一页" }).click();
  const nextPageFirst = many.locator(".quick-query").first();
  await nextPageFirst.getByText("分页提问 25。", { exact: true }).waitFor();
  const pageChoice = nextPageFirst.getByRole("checkbox", { name: /^选中提问和回复/ });
  assert.equal(await pageChoice.isChecked(), true);
  await pageChoice.uncheck();
  await queryPaging.getByRole("button", { name: "上一页" }).click();
  assert.equal(await many.locator(".quick-query").first().getByRole("checkbox").isChecked(), true);
  await queryPaging.getByRole("button", { name: "下一页" }).click();
  assert.equal(await pageChoice.isChecked(), false);
  await many.getByRole("button", { name: "关闭", exact: true }).click();
  await many.waitFor({ state: "hidden" });
  await page.locator(".conversation .message.user").filter({ hasText: "分页提问 25。" })
    .getByRole("checkbox", { name: "选中", checked: false }).waitFor();
  await page.getByRole("button", { name: "清空本会话", exact: true }).click();
  await search.fill("子代理找到了重试日志");
  const childResult = page.getByRole("button", { name: /Codex 排查记录/ });
  await childResult.locator("mark").getByText("子代理找到了重试日志", { exact: true }).waitFor();
  await childResult.click();
  const locatedChild = page.locator(".subagent-details[open] .located-message");
  await locatedChild.getByText("子代理找到了重试日志。", { exact: true }).waitFor();
  await locatedChild.getByRole("checkbox", { name: "选中" }).check();
  await page.getByRole("button", { name: "预览并分享" }).click();
  const childPreview = page.getByRole("dialog", { name: "预览分享" });
  await childPreview.locator(".subagent-details > summary").click();
  await childPreview.getByText("子代理找到了重试日志。", { exact: true }).waitFor();
  assert.equal(await childPreview.getByText("支付超时，先检查失败日志。", { exact: true }).count(), 0);
  await childPreview.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("button", { name: /^查看已选/ }).click();
  await page.getByRole("dialog", { name: "本会话已选消息", exact: true }).getByRole("button", { name: "定位" }).click();
  await locatedChild.waitFor();
  await page.getByRole("button", { name: "管理已选会话" }).click();
  const overview = page.getByRole("dialog", { name: "已选会话", exact: true });
  await overview.getByText("1 个会话 · 1 条已选消息", { exact: true }).waitFor();
  await overview.getByRole("button", { name: "清空全部已选" }).click();
  await overview.getByText("暂无已选会话", { exact: true }).waitFor();
  await overview.getByRole("button", { name: "关闭" }).click();
  assert.equal(await locatedChild.getByRole("checkbox", { name: "选中" }).isChecked(), false);
  await search.fill("支付超时");
  await page.getByText("8 条会话", { exact: true }).waitFor();
  await page.getByRole("button", { name: /ZCode 对话/ }).click();
  const folded = page.locator(".tool-activity");
  assert.equal(await folded.getByText("zhistory-first", { exact: true }).count(), 0);
  await folded.locator("summary").filter({ hasText: "工具记录" }).click();
  await folded.getByText("zhistory-first", { exact: true }).waitFor();
  await folded.getByText("zhistory-second", { exact: true }).waitFor();
  await folded.locator(":scope > summary").click();
  for (const name of ["ZCode 报错截图.png", "ZCode 原始路径.png"]) {
    const image = page.getByRole("img", { name, exact: true });
    await image.waitFor();
    await image.scrollIntoViewIfNeeded();
    assert.equal(await image.evaluate(async (node) => { await node.decode(); return node.naturalWidth; }), 12);
  }
  await page.getByRole("button", { name: "快速选择" }).click();
  const zQuick = page.getByRole("dialog", { name: "快速选择" });
  const zOriginal = zQuick.locator(".quick-query").filter({ hasText: "ZCode 复核支付超时。" });
  const zLater = zQuick.locator(".quick-query").filter({ hasText: "另一个问题，需要独立处理。" });
  await zLater.getByText("暂无回复", { exact: true }).waitFor();
  assert.equal(await zOriginal.getByRole("img").count(), 0);
  await zOriginal.getByRole("button", { name: "查看完整提问" }).click();
  await zOriginal.getByRole("img", { name: "ZCode 报错截图.png", exact: true }).waitFor();
  assert.equal(await zQuick.getByText("复核完毕。", { exact: true }).count(), 0);
  await zOriginal.locator("summary").click();
  await zOriginal.getByText("复核完毕。", { exact: true }).waitFor();
  await zOriginal.getByRole("checkbox", { name: /^选中提问和回复/ }).check();
  await zQuick.getByRole("button", { name: "关闭" }).click();
  await page.locator(".message.assistant").filter({ hasText: "复核完毕。" })
    .getByRole("checkbox", { name: "选中", checked: true }).waitFor();
  assert.equal(await page.locator(".message.user").filter({ hasText: "另一个问题，需要独立处理。" }).getByRole("checkbox", { name: "选中" }).isChecked(), false);
  await page.getByRole("button", { name: "清空本会话" }).click();
  await page.getByRole("button", { name: /Codex 排查记录/ }).click();
  await page.locator(".located-message").getByText("支付超时，先检查失败日志。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "下一处" }).click();
  await page.locator(".located-message").getByText("结论是最多重试两次。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "上一处" }).click();
  await page.locator(".located-message").getByText("支付超时，先检查失败日志。", { exact: true }).waitFor();
  const screenshot = page.getByRole("img", { name: "图片", exact: true });
  const drawing = page.getByRole("img", { name: "故障构图", exact: true });
  await screenshot.waitFor();
  await drawing.waitFor();
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll(".message img")).filter((image) => image.naturalWidth === 12).length === 2);
  const conclusion = page.locator(".message").filter({ hasText: "结论是最多重试两次。" });
  const opening = page.locator(".message.user").filter({ hasText: "支付超时，先检查失败日志。" });
  const followup = page.locator(".message.user").filter({ hasText: "补充要求，遇到 429 停止。" });
  const privateMessage = page.locator(".message.user").filter({ hasText: "QA-NEON-41" });
  await page.getByRole("button", { name: "全选本会话" }).click();
  const openState = page.evaluate(() => new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      const dialog = document.querySelector('dialog[open][aria-label="快速选择"]');
      if (!dialog) return;
      observer.disconnect();
      resolve({ closePresent: Boolean(dialog.querySelector(".panel-heading button")), cards: dialog.querySelectorAll(".quick-query").length });
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
  }));
  await page.getByRole("button", { name: "快速选择", exact: true }).click();
  assert.deepEqual(await openState, { closePresent: true, cards: 0 });
  const afterSelectAll = page.getByRole("dialog", { name: "快速选择", exact: true });
  const quickClose = afterSelectAll.getByRole("button", { name: "关闭", exact: true });
  for (const target of ["label", "padding"]) {
    const points = await quickClose.evaluate((button) => {
      const box = button.getBoundingClientRect();
      const text = button.querySelector("span").getBoundingClientRect();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const label = { x: text.x + text.width / 2, y: text.y + text.height / 2 };
      const padding = { x: box.right - 3, y };
      const edgePoints = [label, padding, { x: box.left + 3, y }, { x, y: box.top + 3 }, { x, y: box.bottom - 3 }];
      return {
        label, padding, width: box.width, height: box.height,
        hitButton: edgePoints.every((point) => document.elementFromPoint(point.x, point.y) === button),
      };
    });
    assert.ok(points.width >= 72 && points.height >= 44);
    assert.equal(points.hitButton, true);
    await page.mouse.click(points[target].x, points[target].y);
    await afterSelectAll.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "快速选择", exact: true }).click();
  }
  const replyCard = afterSelectAll.locator(".quick-query").first();
  assert.equal(await replyCard.getByRole("checkbox", { name: /^选中提问和回复/ }).isChecked(), true);
  const beforeExpand = await quickClose.boundingBox();
  await replyCard.locator("summary").click();
  await replyCard.locator(".quick-answers .message.assistant").first().waitFor();
  assert.deepEqual(await quickClose.boundingBox(), beforeExpand);
  await page.keyboard.press("Escape");
  await afterSelectAll.waitFor({ state: "hidden" });
  assert.equal(await opening.getByRole("checkbox", { name: "选中" }).isChecked(), true);
  assert.equal(await conclusion.getByRole("checkbox", { name: "选中" }).isChecked(), true);
  const allChild = page.locator(".subagent-details").first();
  await allChild.locator(":scope > summary").click();
  assert.equal(await allChild.getByRole("checkbox", { name: "选中" }).isChecked(), true);
  await allChild.locator(":scope > summary").click();
  await privateMessage.getByRole("checkbox", { name: "选中" }).uncheck();
  await page.getByRole("button", { name: "预览并分享" }).click();
  const allPreview = page.getByRole("dialog", { name: "预览分享" });
  await allPreview.getByText("结论是最多重试两次。", { exact: true }).waitFor();
  assert.equal(await allPreview.getByText("QA-NEON-41", { exact: false }).count(), 0);
  await allPreview.getByRole("button", { name: "关闭" }).click();
  await page.setViewportSize({ width: 320, height: 350 });
  await page.getByRole("button", { name: /^查看已选/ }).click();
  const narrowDialog = page.getByRole("dialog", { name: "本会话已选消息", exact: true });
  const narrowClose = narrowDialog.getByRole("button", { name: "关闭" });
  await narrowClose.waitFor();
  const beforeScroll = await narrowClose.boundingBox();
  const layout = await narrowDialog.evaluate((dialog) => {
    const body = dialog.querySelector(".panel-body");
    dialog.querySelector(".chosen-panel h3 > span:last-child").textContent = "unbroken-session-title".repeat(9);
    dialog.querySelector(".chosen-panel li small").textContent = "unbroken-child-agent-name".repeat(9);
    body.scrollTop = body.scrollHeight;
    const bounds = dialog.getBoundingClientRect();
    return {
      insideViewport: bounds.left > 0 && bounds.right < innerWidth && bounds.top > 0 && bounds.bottom < innerHeight,
      bodyScrolled: body.scrollTop > 0,
      horizontalOverflow: body.scrollWidth > body.clientWidth,
      dialogScrolled: dialog.scrollTop > 0,
    };
  });
  assert.deepEqual(layout, { insideViewport: true, bodyScrolled: true, horizontalOverflow: false, dialogScrolled: false });
  assert.deepEqual(await narrowClose.boundingBox(), beforeScroll);
  await narrowClose.click();
  await page.setViewportSize({ width: 1340, height: 900 });
  await page.getByRole("button", { name: "清空本会话" }).click();
  await page.getByRole("button", { name: "快速选择" }).click();
  const quick = page.getByRole("dialog", { name: "快速选择" });
  const firstQuery = quick.locator(".quick-query").filter({ hasText: "支付超时，先检查失败日志。" });
  const secondQuery = quick.locator(".quick-query").filter({ hasText: "补充要求，遇到 429 停止。" });
  await firstQuery.locator(".quick-query-preview").getByText("支付超时，先检查失败日志。").waitFor();
  assert.equal(await quick.getByText("结论是最多重试两次。", { exact: true }).count(), 0);
  const firstCheck = firstQuery.getByRole("checkbox", { name: /^选中提问和回复/ });
  await firstCheck.check();
  await secondQuery.getByRole("checkbox", { name: /^选中提问和回复/ }).check();
  await firstCheck.uncheck();
  await quick.getByRole("button", { name: "关闭" }).click();
  await followup.getByRole("checkbox", { name: "选中", checked: true }).waitFor();
  assert.equal(await opening.getByRole("checkbox", { name: "选中" }).isChecked(), false);
  assert.equal(await followup.getByRole("checkbox", { name: "选中" }).isChecked(), true);
  assert.equal(await conclusion.getByRole("checkbox", { name: "选中" }).isChecked(), true);
  await page.getByRole("button", { name: "清空本会话" }).click();
  await opening.getByRole("checkbox", { name: "选中" }).check();
  await conclusion.getByRole("checkbox", { name: "选中" }).click({ modifiers: ["Shift"] });
  assert.equal(await followup.getByRole("checkbox", { name: "选中" }).isChecked(), true);
  assert.equal(await page.locator(".message.activity").filter({ hasText: "启动子代理" }).getByRole("checkbox", { name: "选中" }).isChecked(), false);
  await page.getByRole("button", { name: /^查看已选/ }).click();
  const choices = page.getByRole("dialog", { name: "本会话已选消息", exact: true });
  await choices.locator("li").filter({ hasText: "QA-NEON-41" }).getByRole("button", { name: "撤选" }).click();
  assert.equal(await choices.getByText("QA-NEON-41", { exact: false }).count(), 0);
  await choices.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("button", { name: "清空本会话" }).click();
  await followup.getByRole("checkbox", { name: "选中" }).check();
  await followup.getByRole("button", { name: "补选上下文" }).click();
  assert.equal(await opening.getByRole("checkbox", { name: "选中" }).isChecked(), true);
  assert.equal(await page.getByText("QA-NEON-41 这条是无关便签", { exact: true }).locator("xpath=ancestor::article").getByRole("checkbox", { name: "选中" }).isChecked(), true);
  await page.getByRole("button", { name: "清空本会话" }).click();
  await conclusion.getByRole("checkbox", { name: "选中" }).check();
  await page.locator(".message").filter({ hasText: "支付超时，先检查失败日志。" }).getByRole("checkbox", { name: "选中" }).check();
  await checkMessageSides(page.locator(".transcript"));
  await checkMessageMarkdown(page.locator(".transcript"));
  assert.equal(await conclusion.getByRole("checkbox", { name: "随消息分享工具记录" }).isChecked(), true);
  await conclusion.getByRole("checkbox", { name: "随消息分享工具记录" }).uncheck();
  const launch = page.locator(".message.activity").filter({ hasText: "启动子代理" });
  assert.equal(await page.getByText("子代理找到了重试日志。", { exact: true }).count(), 0);
  await launch.locator(".subagent-details > summary").click();
  await launch.getByText("子代理找到了重试日志。", { exact: true }).waitFor();
  await launch.locator(".subagent-details > summary").click();
  await launch.getByRole("checkbox", { name: "选中" }).check();
  const includeChild = launch.getByRole("checkbox", { name: "随消息分享子代理记录" });
  assert.equal(await includeChild.isChecked(), false);
  await page.getByRole("button", { name: "预览并分享" }).click();
  const firstPreview = page.getByRole("dialog", { name: "预览分享" });
  await firstPreview.getByText("工具记录", { exact: false }).waitFor();
  assert.equal(await firstPreview.getByText("子代理 · Ada", { exact: true }).count(), 0);
  await firstPreview.getByRole("button", { name: "关闭" }).click();
  await includeChild.check();
  await launch.locator(".subagent-details > summary").click();
  const childChoice = launch.locator(".subagent-details").getByRole("checkbox", { name: "选中", exact: true });
  assert.equal(await childChoice.isChecked(), true);
  await childChoice.uncheck();
  assert.equal(await includeChild.isChecked(), false);
  await page.getByRole("button", { name: "预览并分享" }).click();
  const withoutChild = page.getByRole("dialog", { name: "预览分享" });
  await withoutChild.getByText("结论是最多重试两次。", { exact: true }).waitFor();
  assert.equal(await withoutChild.getByText("子代理 · Ada", { exact: true }).count(), 0);
  await withoutChild.getByRole("button", { name: "关闭" }).click();
  await includeChild.check();
  await launch.locator(".subagent-details > summary").click();

  const screenshotDir = process.env.CROSS_SESSION_QA_DIR;
  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true });
    await page.screenshot({ path: join(screenshotDir, "workbench.png") });
  }

  const selectionSummary = page.locator(".selection-management").getByRole("status");
  await selectionSummary.getByText("共选 1 个会话 · 4 条消息", { exact: true }).waitFor();
  let releaseSession;
  const pendingSession = new Promise((resolve) => { releaseSession = resolve; });
  await page.route("**/api/sessions/claude-code-*", async (route) => {
    await pendingSession;
    await route.continue();
  }, { times: 1 });
  try {
    await page.getByRole("button", { name: /Claude 验证记录/ }).click();
    await page.getByText("正在读取会话…", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "快速选择", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "全选本会话", exact: true }).count(), 0);
  } finally {
    releaseSession();
  }
  const ccOption = page.locator(".message").filter({ hasText: "我会运行重试测试。" }).getByRole("checkbox", { name: "选中" });
  await ccOption.waitFor();
  await selectionSummary.getByText("共选 1 个会话 · 4 条消息", { exact: true }).waitFor();
  await ccOption.check();
  await selectionSummary.getByText("共选 2 个会话 · 5 条消息", { exact: true }).waitFor();
  await page.getByRole("button", { name: /^查看已选/ }).click();
  const currentChoices = page.getByRole("dialog", { name: "本会话已选消息", exact: true });
  await currentChoices.getByText("我会运行重试测试。", { exact: true }).waitFor();
  assert.equal(await currentChoices.getByText("结论是最多重试两次。", { exact: true }).count(), 0);
  await currentChoices.getByRole("button", { name: "清空本会话" }).click();
  await currentChoices.getByText("本会话暂无已选消息", { exact: true }).waitFor();
  await currentChoices.getByRole("button", { name: "关闭" }).click();
  assert.equal(await ccOption.isChecked(), false);
  await selectionSummary.getByText("共选 1 个会话 · 4 条消息", { exact: true }).waitFor();
  assert.equal(await page.locator(".conversation-actions").getByRole("button", { name: /^查看已选/ }).count(), 0);
  await page.getByRole("button", { name: "管理已选会话" }).click();
  await overview.getByText("1 个会话 · 4 条已选消息", { exact: true }).waitFor();
  await overview.getByRole("heading", { name: /Codex 排查记录/ }).waitFor();
  await overview.getByRole("button", { name: "查看消息" }).click();
  await currentChoices.getByText("结论是最多重试两次。", { exact: true }).waitFor();
  assert.equal(await currentChoices.getByText("我会运行重试测试。", { exact: true }).count(), 0);
  await currentChoices.getByRole("button", { name: "返回已选会话" }).click();
  await overview.getByRole("button", { name: "关闭" }).click();
  await ccOption.check();
  await page.getByRole("button", { name: /ZCode 对话/ }).click();
  const zOption = page.locator(".message.user").filter({ hasText: "ZCode 复核支付超时。" }).getByRole("checkbox", { name: "选中" });
  await zOption.check();
  await page.getByRole("button", { name: "管理已选会话" }).click();
  await overview.getByText("3 个会话 · 6 条已选消息", { exact: true }).waitFor();
  await overview.locator("li").filter({ hasText: "ZCode 对话" }).getByRole("button", { name: "移除会话" }).click();
  await overview.getByText("2 个会话 · 5 条已选消息", { exact: true }).waitFor();
  await overview.getByRole("button", { name: "关闭" }).click();
  assert.equal(await zOption.isChecked(), false);
  await zOption.check();
  await page.getByRole("button", { name: "管理已选会话" }).click();
  await overview.getByRole("button", { name: "预览并分享" }).click();
  await page.getByRole("dialog", { name: "预览分享" }).getByRole("button", { name: "关闭" }).click();
  await overview.getByText("3 个会话 · 6 条已选消息", { exact: true }).waitFor();
  await overview.getByRole("button", { name: "预览并分享" }).click();
  let dialog = page.getByRole("dialog", { name: "预览分享" });
  await dialog.getByRole("button", { name: /Codex/ }).waitFor();
  await dialog.getByRole("img", { name: "图片", exact: true }).waitFor();
  await dialog.getByRole("img", { name: "故障构图", exact: true }).waitFor();
  await checkMessageSides(dialog.locator(".transcript"));
  await checkMessageMarkdown(dialog.locator(".transcript"));
  assert.equal(await dialog.getByText("QA-NEON-41", { exact: false }).count(), 0);
  assert.equal(await dialog.getByText("中间有消息未分享", { exact: true }).count(), 0);
  assert.equal(await dialog.locator(".message").filter({ hasText: "结论是最多重试两次。" }).getByText("工具记录", { exact: false }).count(), 0);
  await dialog.getByRole("textbox", { name: "分享标题" }).fill("双来源排查记录");
  await dialog.getByRole("textbox", { name: "分享说明（可选）" }).fill("发来核对重试次数。\n请查看构图与验证结果。");

  await page.route("**/api/publish", (route) => route.fulfill({ status: 502, json: { error: "临时上传失败" } }), { times: 1 });
  await dialog.getByRole("button", { name: "上传并复制链接" }).click();
  await dialog.getByRole("alert").getByText("临时上传失败").waitFor();
  await dialog.getByRole("button", { name: "上传并复制链接" }).click();
  dialog = page.getByRole("dialog", { name: "分享链接" });
  const url = await dialog.getByRole("textbox", { name: "分享链接" }).inputValue();
  assert.ok(url.startsWith(shareUrl + "/s/"));

  await sender.close();
  await stop(local);
  const recipient = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  const reader = await recipient.newPage();
  const toolRequests = [];
  reader.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes("/tools/")) toolRequests.push(path);
  });
  reader.on("pageerror", (error) => pageErrors.push(error.message));
  await reader.goto(url);
  await reader.getByRole("heading", { name: "双来源排查记录" }).waitFor();
  await reader.getByText("发来核对重试次数。 请查看构图与验证结果。", { exact: true }).waitFor();
  await reader.getByText("结论是最多重试两次。").waitFor();
  assert.equal(await reader.getByText("中间有消息未分享", { exact: true }).count(), 0);
  await reader.waitForFunction(() =>
    Array.from(document.querySelectorAll(".message img")).every((image) => image.naturalWidth === 12) &&
    document.querySelectorAll(".message img").length === 2);
  assert.equal(await reader.getByRole("img", { name: "故障构图", exact: true }).count(), 1);
  assert.equal(await reader.getByText("QA-NEON-41", { exact: false }).count(), 0);
  assert.equal(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await checkMessageSides(reader.locator(".transcript"));
  await checkMessageMarkdown(reader.locator(".transcript"));
  assert.equal(await reader.getByRole("region", { name: "表格" }).evaluate((table) => table.scrollWidth > table.clientWidth), true);
  const child = reader.locator(".subagent-details");
  assert.equal(await child.getByText("子代理找到了重试日志。", { exact: true }).count(), 0);
  await child.locator("summary").click();
  await child.getByText("子代理找到了重试日志。", { exact: true }).waitFor();
  const childPicture = child.getByRole("img", { name: "子代理验证图" });
  await childPicture.scrollIntoViewIfNeeded();
  assert.equal(await childPicture.evaluate(async (node) => { await node.decode(); return node.naturalWidth; }), 12);
  assert.equal(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await reader.getByRole("button", { name: /ZCode/ }).click();
  const nativeImage = reader.getByRole("img", { name: "ZCode 报错截图.png", exact: true });
  assert.equal(await nativeImage.evaluate(async (node) => { await node.decode(); return node.naturalWidth; }), 12);
  await reader.getByRole("button", { name: /Claude Code/ }).click();
  await reader.getByRole("heading", { name: "我会运行重试测试。" }).waitFor();
  assert.deepEqual(toolRequests, []);
  await reader.route("**/tools/1", (route) => route.fulfill({ status: 502, json: { error: "临时加载失败" } }), { times: 1 });
  await reader.locator("summary").filter({ hasText: "工具记录" }).click();
  await reader.getByRole("alert").getByRole("button", { name: "重试" }).click();
  await reader.getByText("测试通过", { exact: true }).waitFor();
  await reader.locator("summary").filter({ hasText: "工具记录" }).click();
  await reader.locator("summary").filter({ hasText: "工具记录" }).click();
  await reader.getByText("测试通过", { exact: true }).waitFor();
  const toolPath = new URL(url).pathname.replace("/s/", "/api/shares/") + "/tools/1";
  assert.deepEqual(toolRequests, [toolPath, toolPath]);
  if (screenshotDir) await reader.screenshot({ path: join(screenshotDir, "recipient-mobile.png") });
  const item = reader.waitForEvent("download");
  await reader.getByRole("link", { name: "下载 ZIP" }).click();
  const downloaded = await item;
  const entries = unzipSync(new Uint8Array(await readFile(await downloaded.path())));
  const share = JSON.parse(strFromU8(entries["share.json"]));
  assert.equal(share.note, "发来核对重试次数。\n请查看构图与验证结果。");
  assert.deepEqual(share.sessions.map((session) => session.messages.length), [3, 1, 1]);
  assert.deepEqual(share.sessions[0].messages.map((message) => message.role), ["user", "assistant", "assistant"]);
  assert.equal(share.sessions[0].messages[1].subagents[0].title, "子代理 · Ada");
  assert.deepEqual(share.sessions[0].messages[2].tools, []);
  assert.equal(share.sessions[1].messages[0].tools[0].output, "测试通过");
  assert.equal(Object.keys(entries).filter((entry) => entry.startsWith("images/")).length, 4);
  assert.match(strFromU8(entries["sessions/01-codex.md"]), /> ### 子代理 · Ada/);
  assert.doesNotMatch(strFromU8(entries["sessions/01-codex.md"]), /中间有消息未分享/);
  assert.match(strFromU8(entries["sessions/01-codex.md"]), /> 发来核对重试次数。/);
  assert.match(strFromU8(entries["sessions/01-codex.md"]), /\| 支付超时 \| 通过 \| !\[故障构图\]\(\.\.\/images\/[a-f0-9]{32}\.png\)/);
  assert.doesNotMatch(JSON.stringify(share), /QA-NEON-41|429 reproduced|"gapBefore"/);
  assert.deepEqual(pageErrors, []);
});
