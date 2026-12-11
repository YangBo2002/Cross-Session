import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { unzipSync, strFromU8 } from "fflate";
import { createLocalServer, createShareServer, validateBaseUrl } from "../dist/node/server.js";
import { SourceIndex } from "../dist/node/sources/index.js";
import { ShareStore } from "../dist/node/share.js";
import { makeFixtures } from "./fixtures.mjs";

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), "cross-session-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function open(server, port = 0) {
  server.prependListener("request", (_request, response) => response.setHeader("Connection", "close"));
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

function close(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

const post = (base, path, body) => fetch(base + path, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

test("share service addresses accept a mount path and reject ambiguous paths", () => {
  assert.equal(validateBaseUrl("http://127.0.0.1:8787/"), "http://127.0.0.1:8787");
  assert.equal(validateBaseUrl("https://example.test/crosssession/"), "https://example.test/crosssession");
  for (const suffix of ["/crosssession//api", "/crosssession?query=1", "/crosssession#tag", "/crosssession%2fapi"]) {
    assert.throws(() => validateBaseUrl("https://example.test" + suffix));
  }
});

test("discovers six harnesses, normalizes order and child tools, and reports damaged records", async (t) => {
  const root = await temporary(t);
  const { roots, project } = await makeFixtures(root);
  const zcode = join(root, "zcode", "db.sqlite");
  const hash = async () => createHash("sha256").update(await readFile(zcode)).digest("hex");
  const before = await hash();
  const index = new SourceIndex(undefined, [...roots, roots[0]], false);
  await index.refresh();
  const result = index.find(new URLSearchParams({ q: "支付超时" }));
  assert.deepEqual(result.totals, { codex: 1, "claude-code": 1, hermes: 1, zcode: 1, dsh: 2, qwenpaw: 2 });
  assert.equal(result.sessions.length, 8);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].harness, "codex");
  assert.equal(await hash(), before);
  assert.equal(index.find(new URLSearchParams({ q: "支付超时 429", project, harness: "codex" })).sessions.length, 1);
  assert.equal(index.find(new URLSearchParams({ after: "2200-01-01" })).sessions.length, 0);
  assert.equal(index.find(new URLSearchParams({ q: "旧日志应被最新版本覆盖" })).sessions.length, 0);
  assert.equal(index.find(new URLSearchParams({ q: "快照重复项" })).sessions.length, 0);
  const cases = {
    codex: ["c-u1", "c-u2", "c-private", "c-a1"],
    "claude-code": ["cc-u", "cc-a", "cc-done"],
    hermes: ["1", "2"],
    zcode: ["z-u", "z-a"],
    dsh: ["d-u", "d-a"],
  };
  for (const [harness, expected] of Object.entries(cases)) {
    const item = result.sessions.find((session) => session.harness === harness);
    const transcript = index.session(item.id);
    assert.deepEqual(transcript.messages.map((message) => message.id), expected, harness);
    assert.ok(transcript.messages.some((message) => message.tools.some((tool) => tool.output)), harness);
  }
  const dsh = result.sessions.find((item) => item.harness === "dsh");
  assert.equal(index.session(dsh.id).messages[1].text, "检查完成。");
  const qwen = result.sessions.find((item) => item.title === "QwenPaw 当前会话");
  assert.equal(index.session(qwen.id).messages[1].tools[0].output, "验证输出");
  const snapshot = result.sessions.find((item) => item.title === "QwenPaw 旧快照");
  assert.equal(index.session(snapshot.id).messages[1].text, "旧快照回复。");
});

test("accepts an additional local source, persists it, and rescans without duplicating it", async (t) => {
  const root = await temporary(t);
  const { codexFile } = await makeFixtures(root);
  const config = join(root, "config", "sources.json");
  const index = new SourceIndex(config, [], false);
  const server = createLocalServer(index);
  const base = await open(server);
  t.after(() => close(server));
  assert.equal((await (await fetch(base + "/api/sessions")).json()).sessions.length, 0);
  const add = () => post(base, "/api/sources", { harness: "codex", path: codexFile });
  const results = await Promise.all([add(), add()]);
  for (const result of results) {
    assert.equal(result.status, 200);
    assert.equal((await result.json()).sessions.length, 1);
  }
  const reopened = new SourceIndex(config, [], false);
  await reopened.load();
  await reopened.refresh();
  assert.equal(reopened.find().roots.length, 1);
  assert.equal(reopened.find().sessions.length, 1);
  const rescanned = await post(base, "/api/rescan", {});
  assert.equal((await rescanned.json()).sessions.length, 1);
});

test("publishes just the selected snapshots, survives sender and service restart, and downloads identical JSON", async (t) => {
  const root = await temporary(t);
  const { roots } = await makeFixtures(root);
  const index = new SourceIndex(undefined, roots, false);
  await index.refresh();
  const sessions = index.find().sessions;
  const select = (harness, indexes) => {
    const summary = sessions.find((session) => session.harness === harness);
    const messages = index.session(summary.id).messages;
    return { harness, title: harness + " 交接", messages: indexes.map((i) => messages[i]) };
  };
  const payload = JSON.parse(JSON.stringify({
    version: 1,
    title: "支付超时测试分享",
    sessions: [select("codex", [0, 3]), select("claude-code", [1])],
  }));
  payload.sessions[0].messages[1].subagents = [{ id: "child", title: "旧版子代理", messages: [
    { id: "child-reply", role: "assistant", text: "子代理验证结果。", attachments: [], tools: [
      { id: "child-tool", name: "检查", output: "子代理工具完整结果" },
    ] },
  ] }];
  const legacyPayload = structuredClone(payload);
  legacyPayload.sessions[0].messages[1].gapBefore = true;
  legacyPayload.sessions[0].messages[1].subagents[0].messages[0].gapBefore = true;
  const store = new ShareStore(join(root, "shares"));
  await store.initialize();
  let shareUrl;
  let shareServer = createShareServer(store, () => shareUrl);
  shareUrl = await open(shareServer);
  const sharePort = Number(new URL(shareUrl).port);
  const sender = createLocalServer(index, shareUrl);
  const senderUrl = await open(sender);
  t.after(async () => { await close(sender); await close(shareServer); });

  await close(shareServer);
  const failed = await post(senderUrl, "/api/publish", payload);
  assert.equal(failed.status, 502);
  shareServer = createShareServer(store, () => shareUrl);
  await open(shareServer, sharePort);
  assert.equal((await post(senderUrl, "/api/publish", { ...payload, sourceLog: "unexpected" })).status, 400);
  const created = await post(senderUrl, "/api/publish", legacyPayload);
  assert.equal(created.status, 201);
  const receipt = await created.json();
  const storedPath = join(root, "shares", receipt.id + ".json");
  const fresh = JSON.parse(await readFile(storedPath, "utf8"));
  assert.deepEqual(fresh.share, payload);
  await writeFile(storedPath, JSON.stringify({ ...fresh, share: legacyPayload }));
  await close(sender);
  await close(shareServer);
  shareServer = createShareServer(new ShareStore(join(root, "shares")), () => shareUrl);
  await open(shareServer, sharePort);

  const page = await fetch(receipt.url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Cross-Session/);
  const shareApi = shareUrl + "/api/shares/" + receipt.id;
  const record = await (await fetch(shareApi)).json();
  assert.deepEqual(record.share, payload);
  assert.doesNotMatch(JSON.stringify(record), /QA-NEON-41|补充要求/);
  const reader = await (await fetch(shareApi + "?view=reader")).json();
  assert.equal(reader.share.sessions[0].messages[1].subagents[0].messages[0].tools[0].name, "检查");
  assert.doesNotMatch(JSON.stringify(reader), /429 reproduced|子代理工具完整结果|"gapBefore"/);
  const details = await (await fetch(shareApi + "/tools/0")).json();
  assert.deepEqual(details.tools[JSON.stringify(["child", "child-reply"])],
    payload.sessions[0].messages[1].subagents[0].messages[0].tools);
  assert.equal((await fetch(shareApi + "/tools/2")).status, 404);
  assert.equal((await fetch(shareUrl + "/api/sessions")).status, 404);

  const file = await fetch(receipt.url + "/download");
  assert.match(file.headers.get("content-disposition"), /\.zip/);
  const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
  assert.deepEqual(JSON.parse(strFromU8(entries["share.json"])), payload);
  assert.deepEqual(Object.keys(entries).sort(), ["sessions/01-codex.md", "sessions/02-claude-code.md", "share.json"]);
  assert.match(strFromU8(entries["sessions/01-codex.md"]), /429 reproduced/);
  assert.doesNotMatch(strFromU8(entries["sessions/01-codex.md"]), /QA-NEON-41|补充要求|中间有消息未分享/);
});
