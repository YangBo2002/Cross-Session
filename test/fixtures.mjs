import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";

export const samplePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAwAAAAHCAIAAACz0DtzAAAAEUlEQVR4nGPQLbhLEDEMa0UAiPF8CZPYBNgAAAAASUVORK5CYII=",
  "base64",
);

const day = new Date();
const time = day.toISOString();
const millis = day.getTime();
const text = (value) => ({ type: "text", text: value });
const jsonl = (items) => items.map((item) => JSON.stringify(item)).join("\n") + "\n";

async function file(path, data) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
}

async function database(path, setup) {
  await mkdir(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    setup(db);
  } finally {
    db.close();
  }
}

export async function makeFixtures(root, { images = false } = {}) {
  const codex = join(root, "codex");
  const claude = join(root, "claude");
  const hermes = join(root, "hermes");
  const zcode = join(root, "zcode");
  const dsh = join(root, "dsh");
  const qwenpaw = join(root, "qwenpaw");
  const project = join(root, "retry-demo");

  const codexRow = (payload, type = "response_item") => ({ timestamp: time, type, payload });
  const codexMessage = (role, id, body, attachments = []) => codexRow({
    type: "message", role, id, content: [{ type: role === "user" ? "input_text" : "output_text", text: body }, ...attachments],
  });
  const asset = join(project, "故障构图.png");
  const childAsset = join(project, "子代理验证图.png");
  if (images) {
    await file(asset, samplePng);
    await file(childAsset, samplePng);
    await file(join(codex, "rollout-child.jsonl"), jsonl([
      codexRow({ id: "child", cwd: project, source: { subagent: { thread_spawn: { parent_thread_id: "c1", agent_nickname: "Ada" } } } }, "session_meta"),
      codexMessage("assistant", "child-a", "子代理找到了重试日志。\n\n![子代理验证图](<" + childAsset + ">)"),
    ]));
  }
  const screenshot = images ? [{ type: "input_image", image_url: "data:image/png;base64," + samplePng.toString("base64") }] : [];
  const markdownReply = [
    "### 重试结果", "", "**重试已验证**，~~无限重试~~。", "",
    "| 场景 | 状态 | 截图 | 结果说明 | 检查依据 |", "| --- | --- | --- | --- | --- |",
    "| 支付超时 | 通过 | ![故障构图](<" + asset + ">) | 遇到限流错误时不再重试 | 使用本地测试样本验证重试次数 |", "",
    "- [x] 复现超时", "- [ ] 完成部署", "", "```js", 'const attempts = 2;', "```", "",
    "测试说明[^retry]，详见 https://example.org/cross-session", "", "[^retry]: 助手记录。",
  ].join("\n");
  await file(join(codex, "rollout-codex.jsonl"), jsonl([
    codexRow({ id: "c1", cwd: project, title: "Codex 排查记录" }, "session_meta"),
    codexMessage("user", "c-u1", "支付超时，先检查失败日志。" +
      (images ? "\n\n任务说明[^retry]。\n\n[^retry]: 用户记录。" : ""), screenshot),
    codexRow({ type: "item_completed", item: { type: "userMessage", id: "c-u1", content: [text("支付超时，先检查失败日志。")] } }, "event_msg"),
    codexMessage("user", "c-u2", "补充要求，遇到 429 停止。"),
    codexMessage("user", "c-private", "QA-NEON-41 这条是无关便签"),
    ...(images ? [codexRow({ type: "item_completed", item: {
      type: "subAgentActivity", kind: "started", agentThreadId: "child", id: "spawn-child",
    } }, "event_msg")] : []),
    codexRow({ type: "function_call", call_id: "c-tool", name: "check", arguments: '{"check":"retry"}' }),
    codexRow({ type: "function_call_output", call_id: "c-tool", output: "429 reproduced" }),
    codexMessage("assistant", "c-a1", "结论是最多重试两次。" + (images ? "\n\n" + markdownReply : "")),
  ]) + '{"incomplete"');
  await file(join(codex, "rollout-broken.jsonl"), "{}\n{broken}\n{}\n");

  const cc = (role, id, contents) => ({
    type: role, sessionId: "cc1", cwd: project, timestamp: time, uuid: id,
    message: { id, role, content: contents },
  });
  await file(join(claude, "project", "valid.jsonl"), jsonl([
    { type: "custom-title", customTitle: "Claude 验证记录" },
    cc("user", "cc-u", [text("验证支付超时。")]),
    cc("assistant", "cc-a", [text("我会运行重试测试。")]),
    cc("assistant", "cc-a", [text("我会运行重试测试。"), { type: "tool_use", id: "cc-tool", name: "test", input: { set: "retry" } }]),
    cc("user", "cc-r", [{ type: "tool_result", tool_use_id: "cc-tool", content: "测试通过" }]),
    cc("assistant", "cc-done", [text("结论已经验证。")]),
  ]));

  await database(join(hermes, "state.db"), (db) => {
    db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, started_at REAL); CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL, tool_calls TEXT, tool_call_id TEXT, tool_name TEXT)");
    db.prepare("INSERT INTO sessions VALUES (?,?,?,?)").run("h1", "Hermes 对话", project, millis / 1000);
    const put = db.prepare("INSERT INTO messages VALUES (?,?,?,?,?,?,?,?)");
    put.run(1, "h1", "user", "查一下支付超时。", millis / 1000, null, null, null);
    put.run(2, "h1", "assistant", "执行一次验证。", millis / 1000, JSON.stringify([{ id: "h-call", function: { name: "verify", arguments: "{}" } }]), null, null);
    put.run(3, "h1", "tool", "已复现", millis / 1000, null, "h-call", "verify");
  });

  const artifact = "tool-result-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  if (images) await file(join(zcode, "artifacts", "z1", `attachment-1-${artifact}.txt`),
    "data:image/png;base64," + samplePng.toString("base64"));
  await database(join(zcode, "db.sqlite"), (db) => {
    db.exec("CREATE TABLE session (id TEXT, title TEXT, directory TEXT, time_updated INTEGER, time_deleted INTEGER); CREATE TABLE message (id TEXT, session_id TEXT, sequence INTEGER, time_created INTEGER, data TEXT); CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, sequence INTEGER, time_created INTEGER, data TEXT)");
    db.prepare("INSERT INTO session VALUES (?,?,?,?,?)").run("z1", "ZCode 对话", project, millis, null);
    const addMessage = db.prepare("INSERT INTO message VALUES (?,?,?,?,?)");
    addMessage.run("z-a", "z1", 5, millis - 1, JSON.stringify({ role: "assistant", parentID: "z-u" }));
    addMessage.run("z-u", "z1", 1, millis, JSON.stringify({ role: "user" }));
    const add = db.prepare("INSERT INTO part VALUES (?,?,?,?,?,?)");
    add.run("u", "z-u", "z1", 1, millis, JSON.stringify(text("ZCode 复核支付超时。")));
    if (images) {
      addMessage.run("z-u2", "z1", 4, millis, JSON.stringify({ role: "user" }));
      add.run("u2", "z-u2", "z1", 1, millis, JSON.stringify(text("另一个问题，需要独立处理。")));
      const image = (id, filename, path) => JSON.stringify({
        type: "file", mime: "image/png", filename, url: "zcode-artifact://z1/" + id, source: { type: "file", path },
      });
      add.run("image", "z-u", "z1", 2, millis, image(artifact, "ZCode 报错截图.png", join(root, "已移走.png")));
      add.run("fallback", "z-u", "z1", 3, millis, image("tool-result-gone", "ZCode 原始路径.png", asset));
      for (const [sequence, id] of [[2, "zhistory-first"], [3, "zhistory-second"]]) {
        addMessage.run(id, "z1", sequence, millis, JSON.stringify({ role: "assistant" }));
        add.run(id, id, "z1", 1, millis, JSON.stringify({ type: "tool", tool: "check", callID: id, state: { output: id } }));
      }
    }
    add.run("t", "z-a", "z1", 2, millis, JSON.stringify({ type: "tool", tool: "check", callID: "z-tool", state: { status: "completed", input: {}, output: "passed" } }));
    add.run("a", "z-a", "z1", 1, millis + 1, JSON.stringify(text("复核完毕。")));
  });

  const dshRow = (type, seq, data) => ({ type, seq, data, time: millis });
  const head = (id, version) => ({ type: "session", version, id, createdAt: millis, cwd: project });
  const dshLog = (id, version, body) => [
    head(id, version),
    dshRow("user/message", 1, { role: "user", id: "d-u", content: [text(body)] }),
    { type: "text-chunks", seq0: 2, time0: millis, data: { turn: 1, step: 1, texts: ["检查完成", "。"] } },
    dshRow("assistant/message", 4, { turn: 1, step: 1, message: { role: "assistant", id: "d-a", content: [
      text("检查完成。"), { type: "tool-call", id: "d-tool", name: "verify", arguments: "{}" },
    ] } }),
    dshRow("tool/result", 5, { message: { id: "d-r", role: "assistant", content: [
      { type: "tool-result", toolCallId: "d-tool", content: [text("结果与预期一致")] },
    ] } }),
  ];
  const dshPath = join(dsh, "_project", "first");
  const compressed = (entries) => Buffer.concat(entries.map((entry) => zstdCompressSync(Buffer.from(jsonl([entry])))));
  await file(join(dshPath, "session.jsonl"), jsonl(dshLog("d-old", 0, "旧日志应被最新版本覆盖")));
  await file(join(dshPath, "session.v4.jsonl.zstd"), compressed(dshLog("d1", 4, "DSH 新版本支付超时。")));
  await file(join(dsh, "_project", "second", "session.jsonl.zstd"), compressed(dshLog("d2", 0, "DSH 旧版本支付超时。")));

  const workspace = join(qwenpaw, "workspaces", "default");
  await file(join(workspace, "chats.json"), JSON.stringify({ chats: [
    { session_id: "q1", name: "QwenPaw 当前会话" }, { session_id: "q2", name: "QwenPaw 旧快照" },
  ] }));
  await file(join(workspace, "sessions", "channels", "console", "user_q1.json"), JSON.stringify({
    agent: { memory: { content: [{ id: "dup", role: "user", content: "快照重复项" }] } },
  }));
  await file(join(workspace, "sessions", "user_q2.json"), JSON.stringify({
    agent: { memory: { content: [
      { id: "q-u2", role: "user", content: [text("旧快照里的支付超时。")] },
      { id: "q-a2", role: "assistant", content: [text("旧快照回复。")] },
    ] } },
  }));
  await database(join(workspace, "history.db"), (db) => {
    db.exec("CREATE TABLE conversation_history (seq INTEGER PRIMARY KEY, session_id TEXT, kind TEXT, role TEXT, content TEXT, name TEXT, blocks TEXT, created_at TEXT, tool_call_id TEXT, tool_state TEXT)");
    const add = db.prepare("INSERT INTO conversation_history VALUES (?,?,?,?,?,?,?,?,?,?)");
    add.run(1, "q1", "context_msg", "user", "QwenPaw 检查支付超时。", null, null, time, null, null);
    add.run(2, "q1", "model_turn", "assistant", "正在检查", null, JSON.stringify([
      text("正在检查"), { type: "tool_use", id: "q-tool", name: "verify", input: {} },
    ]), time, null, null);
    add.run(3, "q1", "tool_result", "assistant", "验证输出", "verify", null, time, "q-tool", "success");
  });

  return {
    roots: [
      { harness: "codex", path: codex }, { harness: "claude-code", path: claude },
      { harness: "hermes", path: hermes }, { harness: "zcode", path: zcode },
      { harness: "dsh", path: dsh }, { harness: "qwenpaw", path: qwenpaw },
    ],
    project, codexFile: join(codex, "rollout-codex.jsonl"),
  };
}
