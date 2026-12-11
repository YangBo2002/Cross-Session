import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, writeFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { SourceIndex } from "../dist/node/sources/index.js";
import { createLocalServer, createShareServer } from "../dist/node/server.js";
import { ShareStore } from "../dist/node/share.js";
import { samplePng } from "./fixtures.mjs";

const id = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const archivedId = "33333333-3333-4333-8333-333333333333";
const orphanId = "44444444-4444-4444-8444-444444444444";
const childId = "55555555-5555-4555-8555-555555555555";
const rolloutName = (key) => "rollout-2026-12-10T10-00-00-" + key + ".jsonl.zst";
const now = Date.now();
const spawnedBy = (nickname) => ({ subagent: { thread_spawn: { parent_thread_id: id, depth: 1, agent_nickname: nickname } } });
const jsonl = (record) => JSON.stringify(record) + "\n";
const text = (body) => ({ type: "text", text: body });
const stop = (server) => server.listening ? new Promise((resolve) => server.close(resolve)) : Promise.resolve();
async function start(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

function database(path, setup) {
  const db = new DatabaseSync(path);
  try { setup(db); } finally { db.close(); }
}

async function fixture(root) {
  const imagePath = join(root, "图 二.png");
  await writeFile(imagePath, samplePng);
  database(join(root, "state_5.sqlite"), (db) => {
    db.exec("CREATE TABLE threads (id TEXT, name TEXT, title TEXT, cwd TEXT, updated_at_ms INTEGER, rollout_path TEXT, source TEXT, agent_nickname TEXT)");
    const path = join(root, rolloutName(id + "_" + otherId).replace(/\.zst$/, ""));
    const insert = db.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    insert.run(id, "  ", "分层存储会话", root, now, path, "vscode", null);
    insert.run(childId, null, "", root, now, join(root, rolloutName(childId)), JSON.stringify(spawnedBy("旧昵称")), "Ada");
  });
  database(join(root, "thread_history_1.sqlite"), (db) => {
    db.exec("CREATE TABLE thread_items (thread_id TEXT, item_json TEXT, item_type TEXT, rollout_ordinal INTEGER, created_at_ms INTEGER, turn_id TEXT)");
    const insert = db.prepare("INSERT INTO thread_items VALUES (?,?,?,?,?,?)");
    const add = (ordinal, item, thread = id, turn = null) => insert.run(thread, JSON.stringify(item), item.type, ordinal, now, turn);
    add(3, { id: "a1", type: "agentMessage", text: "构图草案\n\n![概览图](<" + imagePath + ">)" });
    add(1, { id: "u1", type: "userMessage", content: [text("真实截图"), { type: "image", url: "data:image/png;base64," + samplePng.toString("base64") }] });
    add(2, { id: "cmd", type: "commandExecution", command: "render", aggregatedOutput: "完成", exitCode: 0 });
    add(4, { id: "u2", type: "userMessage", content: [text("本地附件"), { type: "localImage", path: imagePath }] });
    add(5, { id: "private", type: "userMessage", content: [text("无关消息"), { type: "localImage", path: join(root, "private.png") }] });
    add(6, { id: "missing", type: "userMessage", content: [text("已移动附件"), { type: "localImage", path: join(root, "moved.png") }] });
    add(7, { id: "continued-user", type: "userMessage", content: [text("续段追问")] }, otherId, "continuation-turn");
    add(8, { id: "spawn", type: "subAgentActivity", kind: "started", agentThreadId: childId }, otherId);
    add(9, { id: "continued-reply", type: "agentMessage", text: "续段回复" }, otherId, "continuation-turn");
    add(1, { id: "orphan", type: "userMessage", content: [text("未登记的残留数据")] }, orphanId);
    add(1, { id: "child-message", type: "agentMessage", text: "子代理已完成核对。" }, childId);
  });
  await writeFile(join(root, "private.png"), samplePng);
  const rollout = (key, content, source, role = "user") => [
    { type: "session_meta", payload: { id: key, cwd: root, source } },
    { type: "response_item", payload: { id: "archived", type: "message", role, content: [text(content)] } },
  ].map((record) => zstdCompressSync(Buffer.from(jsonl(record))));
  await writeFile(join(root, rolloutName(id)), Buffer.concat(rollout(id, "旧版重复内容")));
  await writeFile(join(root, rolloutName(id + "_" + otherId)), Buffer.from("skip invalid migration backup"));
  await writeFile(join(root, rolloutName(archivedId)), Buffer.concat(rollout(archivedId, "独立压缩归档", spawnedBy("Turing"), "assistant")));
  return imagePath;
}

test("indexes Codex paginated and compressed history and ships existing images without relying on sender files", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "cross-session-codex-media-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const imagePath = await fixture(directory);
  const index = new SourceIndex(undefined, [{ harness: "codex", path: directory }], false);
  await index.refresh();
  const found = index.find();
  assert.equal(found.sessions.length, 1);
  assert.equal(found.issues.length, 0);
  const [archivedMatch] = index.find(new URLSearchParams({ q: "独立压缩归档" })).sessions;
  assert.equal(archivedMatch.id, found.sessions[0].id);
  assert.equal(archivedMatch.hit.match, "独立压缩归档");
  assert.equal(archivedMatch.hit.messageId, "archived");
  assert.equal(archivedMatch.hit.branch.length, 1);
  assert.equal(index.find(new URLSearchParams({ q: "子代理 Ada" })).sessions[0].id, found.sessions[0].id);
  assert.equal(index.find(new URLSearchParams({ q: "旧版重复内容" })).sessions.length, 0);
  assert.equal(index.find(new URLSearchParams({ q: "未登记的残留数据" })).sessions.length, 0);

  const summary = found.sessions.find((row) => row.title === "分层存储会话");
  assert.equal(summary.messageCount, 7);
  assert.deepEqual(index.find(new URLSearchParams({ q: "续段追问" })).sessions, [{ ...summary,
    hit: { messageId: "continued-user", branch: [], before: "", match: "续段追问", after: "" },
  }]);
  const { messages, messageLinks } = index.session(summary.id);
  assert.deepEqual(messageLinks, {
    "continued-user": { turnId: "continuation-turn" }, "continued-reply": { turnId: "continuation-turn" },
  });
  assert.equal(summary.messageLinks, undefined);
  assert.deepEqual(messages.filter((message) => !message.subagents).map(({ id, role }) => [id, role]), [
    ["u1", "user"], ["a1", "assistant"], ["u2", "user"], ["private", "user"], ["missing", "user"],
    ["continued-user", "user"], ["continued-reply", "assistant"],
  ]);
  assert.equal(messages[6].tools[0].name, "启动子代理");
  assert.equal(messages[6].subagents[0].title, "子代理 · Ada");
  assert.equal(messages[6].subagents[0].messages[0].id, "child-message");
  assert.equal(messages[7].id, "continued-reply");
  assert.equal(messages[8].subagents[0].title, "子代理 · Turing");
  const [user, assistant, localUser, ignored, missing] = messages;
  const attachedId = user.attachments[0].imageId;
  const inlineId = assistant.attachments[0].imageId;
  const ignoredId = ignored.attachments[0].imageId;
  assert.match(assistant.text, /cross-session-image:/);
  assert.doesNotMatch(JSON.stringify(messages), /图 二\.png|data:image|private\.png/);
  assert.equal(localUser.attachments[0].imageId, inlineId);
  assert.equal(assistant.tools[0].output, "完成");

  const store = new ShareStore(join(directory, "shares"));
  await store.initialize();
  let shareServiceUrl;
  const shares = createShareServer(store, () => shareServiceUrl);
  shareServiceUrl = await start(shares);
  t.after(() => stop(shares));
  const sender = createLocalServer(index, shareServiceUrl);
  const workbench = await start(sender);
  t.after(() => stop(sender));

  for (const media of [attachedId, inlineId]) {
    const result = await fetch(workbench + "/api/images/" + media);
    assert.equal(result.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), samplePng);
  }

  const published = await fetch(workbench + "/api/publish", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: 1, title: "含图会话", sessions: [
      { harness: "codex", title: "记录", messages: [user, assistant, localUser, missing] },
    ] }),
  });
  assert.equal(published.status, 201);
  const receipt = await published.json();
  await stop(sender);
  await unlink(imagePath);

  for (const media of [attachedId, inlineId]) {
    const result = await fetch(receipt.url + "/images/" + media);
    assert.equal(result.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), samplePng);
  }
  assert.equal((await fetch(receipt.url + "/images/" + ignoredId)).status, 404);
  assert.equal((await fetch(receipt.url + "/images/" + missing.attachments[0].imageId)).status, 404);

  const download = await fetch(receipt.url + "/download");
  const zip = unzipSync(new Uint8Array(await download.arrayBuffer()));
  const archive = JSON.parse(strFromU8(zip["share.json"]));
  assert.deepEqual(Object.keys(archive.images).sort(), [attachedId, inlineId].sort());
  assert.deepEqual(Buffer.from(zip["images/" + inlineId + ".png"]), samplePng);
  assert.deepEqual(Buffer.from(zip["images/" + attachedId + ".png"]), samplePng);
  const markdown = strFromU8(zip["sessions/01-codex.md"]);
  assert.ok(markdown.includes("![概览图](../images/" + inlineId + ".png)"));
  assert.ok(markdown.includes("原图不可用"));
  assert.doesNotMatch(markdown, /无关消息|cross-session-image:/);
});
