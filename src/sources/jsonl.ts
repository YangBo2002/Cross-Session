import type { Session } from "../model.js";
import { basename } from "node:path";
import { content, jsonLines, list, makeSession, object, readChatMessage, readJson, role, str, Timeline, timestamp, toolValue } from "./common.js";
import type { Entry } from "./common.js";
import { codexSpawnSource, recordCodexLaunch, rememberCodexOrigin } from "./codex-relations.js";
import { codexUserContent } from "./codex-images.js";

export function codexTitle(meta: Entry): string {
  const title = str(meta.name).trim() || str(meta.title).trim();
  if (title) return title;
  const source = object(readJson(meta.source));
  if (!Object.hasOwn(source, "subagent")) return "";
  const spawn = codexSpawnSource(meta);
  const label = str(meta.agent_nickname).trim() || str(spawn.agent_nickname).trim()
    || str(meta.agent_role).trim() || str(spawn.agent_role).trim();
  return label ? "子代理 · " + label : "子代理会话";
}

function codexMessage(timeline: Timeline, item: Entry, at?: number): void {
  const type = str(item.type);
  const id = str(item.call_id) || str(item.id);
  if (type === "message") {
    const kind = role(item.role);
    if (!kind) return;
    const value = content(kind === "user" ? codexUserContent(item.content) : item.content);
    const firstLine = value.text.trimStart().split("\n", 1)[0];
    if (kind === "user" && (/^<(environment_context|INSTRUCTIONS|app-context|permissions instructions|collaboration_mode)>$/.test(firstLine) ||
      /^# AGENTS\.md instructions/.test(firstLine))) return;
    timeline.message(kind, value, id, at);
  }
  if (id && (type === "function_call" || type === "custom_tool_call")) {
    timeline.call({ id, name: str(item.name) || "工具调用", input: toolValue(item.arguments ?? item.input) });
  }
  if (id && (type === "function_call_output" || type === "custom_tool_call_output")) {
    const output = object(item.output);
    timeline.result(id, toolValue(output.content ?? output.text ?? item.output), typeof output.success === "boolean" ? !output.success : undefined);
  }
}

export function codexEvent(timeline: Timeline, item: Entry, at?: number): void {
  if (recordCodexLaunch(timeline, item, at)) return;
  const type = str(item.type);
  if (type === "userMessage") timeline.message("user", content(codexUserContent(item.content)), str(item.id), at);
  if (type === "agentMessage") {
    const value = content(item.content ?? item.text);
    timeline.message("assistant", value, str(item.id), at);
  }
  if (type === "imageGeneration" && str(item.savedPath)) {
    timeline.message("assistant", content([{ type: "localImage", path: item.savedPath }]), str(item.id), at);
  }
  if (type === "mcpToolCall" || type === "dynamicToolCall" || type === "fileChange" || type === "webSearch" ||
    type === "functionCallOutput" || type === "collabAgentToolCall") {
    const id = str(item.id);
    if (!id) return;
    timeline.call({
      id, name: str(item.tool) || str(item.name) || type,
      input: toolValue(item.arguments ?? item.changes ?? item.query ?? item.prompt),
      output: toolValue(item.result ?? item.output ?? item.error),
      failed: item.status === "failed" || Boolean(item.error) || undefined,
    });
  }
  if (type === "commandExecution" && str(item.id)) {
    timeline.call({
      id: str(item.id), name: "commandExecution", input: toolValue(item.command),
      output: toolValue(item.aggregatedOutput),
      failed: item.status === "failed" || (typeof item.exitCode === "number" && item.exitCode !== 0),
    });
  }
}

export async function readCodex(path: string, modifiedAt: number): Promise<Session[]> {
  const canonical = new Timeline();
  const projected = new Timeline();
  const legacy = new Timeline();
  let meta: Entry = {};
  let seen = false;
  for await (const row of jsonLines(path)) {
    const item = object(row.payload);
    const at = timestamp(row.timestamp);
    if (row.type === "session_meta") {
      if (!Object.keys(meta).length) meta = item;
      seen = true;
    }
    if (row.type === "response_item") {
      codexMessage(canonical, item, at);
      seen = true;
    }
    if (row.type === "event_msg") {
      if (item.type === "item_completed") {
        const completed = object(item.item);
        recordCodexLaunch(canonical, completed, at);
        recordCodexLaunch(legacy, completed, at);
        codexEvent(projected, completed, at);
      } else if (item.type === "collab_agent_spawn_end") {
        for (const history of [canonical, projected, legacy]) recordCodexLaunch(history, item, at);
      }
      if (item.type === "user_message" || item.type === "UserMessage") {
        legacy.message("user", content(item.content ?? item.message), str(item.id), at);
      }
      if (item.type === "agent_message" || item.type === "AgentMessage") {
        legacy.message("assistant", content(item.content ?? item.message), str(item.id), at);
      }
    }
  }
  const variants = [canonical.finish(), projected.finish(), legacy.finish()];
  const references = new Map<string, (typeof variants)[number][number]["attachments"]>();
  for (const transcript of variants.slice(1)) {
    for (const message of transcript) {
      if (message.attachments.length) references.set(message.id, message.attachments);
    }
  }
  for (const message of variants[0]) {
    const attachments = references.get(message.id);
    if (attachments && !message.attachments.length) message.attachments = attachments;
  }
  const messages = variants.find((history) => history.some((message) => message.text)) ??
    variants.find((history) => history.length) ?? [];
  if (!seen && !messages.length) throw new Error("找不到 Codex 会话记录");
  if (!messages.length) return [];
  const session = makeSession("codex", str(meta.id) || str(meta.session_id) || basename(path), {
    title: codexTitle(meta), project: str(meta.cwd), updatedAt: modifiedAt,
  }, messages);
  rememberCodexOrigin(session, meta);
  return [session];
}

export async function readClaude(path: string, modifiedAt: number): Promise<Session[]> {
  const records: { entry: Entry; at?: number; id: string }[] = [];
  const assistant = new Map<string, { entry: Entry; at?: number; id: string }>();
  let sessionId = "";
  let project = "";
  let title = "";
  let hasRows = false;
  for await (const row of jsonLines(path)) {
    if (row.type === "custom-title") title = str(row.customTitle) || title;
    if (row.type === "summary" && !title) title = str(row.summary);
    if (row.type !== "user" && row.type !== "assistant") continue;
    hasRows = true;
    sessionId ||= str(row.sessionId);
    project ||= str(row.cwd);
    if (row.isMeta || row.isCompactSummary) continue;
    const entry = object(row.message);
    const nativeId = str(entry.id) || str(row.uuid);
    const at = timestamp(row.timestamp);
    if (entry.role === "assistant" && nativeId) {
      const existing = assistant.get(nativeId);
      if (existing && Array.isArray(existing.entry.content) && Array.isArray(entry.content)) {
        const blocks = list(existing.entry.content);
        const previous = new Set(blocks.map((block) => JSON.stringify(block)));
        existing.entry = { ...existing.entry, content: [...blocks, ...entry.content.filter((block) => !previous.has(JSON.stringify(block)))] };
        continue;
      }
    }
    const record = { entry, at, id: nativeId };
    records.push(record);
    if (entry.role === "assistant" && nativeId) assistant.set(nativeId, record);
  }
  if (!hasRows) throw new Error("找不到 Claude Code 会话记录");
  const timeline = new Timeline();
  for (const row of records) readChatMessage(timeline, row.entry, row.id, row.at);
  const messages = timeline.finish();
  if (!messages.length) return [];
  const identity = /^agent-/.test(basename(path)) ? path : sessionId || basename(path);
  return [makeSession("claude-code", identity, { title, project, updatedAt: modifiedAt }, messages)];
}
