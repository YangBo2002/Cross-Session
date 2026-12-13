import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { packageLanguage } from "../dist/node/language.js";

const cli = fileURLToPath(new URL("../bin/cross-session.js", import.meta.url));
const env = { ...process.env };
delete env.CROSS_SESSION_LANG;
delete env.CROSS_SESSION_PUBLIC_URL;

test("the CLI resolves --lang before CROSS_SESSION_LANG and the package default", () => {
  const run = (args, language) => spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8", env: language ? { ...env, CROSS_SESSION_LANG: language } : env,
  });
  assert.match(run(["--help"]).stdout, packageLanguage === "zh" ? /^用法/ : /^Usage/);
  assert.match(run(["--help"], "en").stdout, /^Usage cross-session .*--lang zh\|en/);
  assert.match(run(["serve", "--lang", "zh", "--help"], "en").stdout, /^用法 cross-session serve/);
  assert.match(run(["--lang", "en", "--source", "bad"], "zh").stderr, /Specify each source/);
  const invalid = run(["--lang", "invalid", "--help"]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /--lang/);
});

async function start(t, args) {
  const child = spawn(process.execPath, [cli, ...args], { env: { ...env, CROSS_SESSION_LANG: "zh" } });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, "close");
      child.kill();
      await stopped;
    }
  });
  const [output] = await once(child.stdout, "data");
  const match = /Cross-Session (?:local workbench|share service) (http:\/\/127\.0\.0\.1:\d+)/.exec(String(output));
  assert.ok(match, String(output));
  return match[1];
}

test("both CLI modes honor --lang and downloads translate labels without changing messages", { timeout: 10_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cross-session-language-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const local = await start(t, ["--no-open", "--local-only", "--config", join(dir, "sources.json"),
    "--no-default-sources", "--source", "codex=" + join(dir, "missing"), "--lang", "en"]);
  const html = await (await fetch(local)).text();
  assert.match(html, /<html lang="en">/);
  assert.match(html, /id="root"[^>]*data-language="en"/);
  const scanned = await (await fetch(local + "/api/sessions")).json();
  assert.equal(scanned.issues[0].detail, "Path not found.");
  assert.equal((await (await fetch(local + "/api/sessions?lang=zh")).json()).issues[0].detail, "路径不存在");
  const remote = await start(t, ["serve", "--lang", "en", "--port", "0", "--data-dir", dir]);
  const api = remote + "/api/shares";
  assert.equal((await (await fetch(api + "/bad")).json()).error, "Share not found.");
  assert.equal((await (await fetch(api + "/bad?lang=zh")).json()).error, "分享链接不存在");
  const chat = {
    version: 1, title: "标题", note: "分享说明", sessions: [{
      harness: "codex", title: "测试", messages: [{
        role: "user", id: "q", text: "用户选择了这段中文。", tools: [],
        attachments: [{ name: "图.png", type: "image", imageId: "a".repeat(32) }],
        subagents: [{ id: "c", title: "测试分支", messages: [{
          role: "assistant", id: "r", text: "助手", attachments: [],
          tools: [{ id: "t", name: "test", input: "原始输入", output: "原始结果", failed: true }],
        }] }],
      }],
    }],
  };
  const response = await fetch(api, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(chat),
  });
  assert.equal(response.status, 201);
  const { url } = await response.json();
  assert.match(await (await fetch(url)).text(), /data-language="en"/);
  // The tab handles its own query override, while data-language identifies the service default.
  assert.match(await (await fetch(url + "?lang=zh")).text(), /data-language="en"/);
  const markdown = async (suffix) => {
    const zip = unzipSync(new Uint8Array(await (await fetch(url + "/download" + suffix)).arrayBuffer()));
    assert.deepEqual(JSON.parse(strFromU8(zip["share.json"])), chat);
    return strFromU8(zip["sessions/01-codex.md"]);
  };
  const english = await markdown("");
  assert.match(english, /## User[\s\S]*用户选择了这段中文。/);
  assert.match(english, /Attachment 图\.png \(image unavailable\)/);
  assert.match(english, /> ## Assistant[\s\S]*> 助手/);
  assert.match(english, /test \(failed\)[\s\S]*Input[\s\S]*原始输入[\s\S]*Output[\s\S]*原始结果/);
  assert.match(await markdown("?lang=zh"), /## 用户[\s\S]*原图不可用[\s\S]*> ## 助手[\s\S]*test（失败）/);
  assert.equal(await markdown("?lang=en"), english);
  assert.equal(await markdown("?lang=invalid"), english);
});
