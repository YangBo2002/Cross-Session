import { readFile } from "node:fs/promises";
import { decompress } from "fzstd";
import type { Session } from "../model.js";
import { content, makeSession, object, readChatMessage, readJson, str, Timeline, timestamp, toolValue } from "./common.js";
import type { Entry } from "./common.js";

export const dshFile = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/;

function stepId(data: Entry): string {
  return JSON.stringify([data.turn ?? null, data.step ?? null]);
}

export async function readDsh(path: string, modifiedAt: number): Promise<Session[]> {
  const bytes = await readFile(path);
  const expanded = path.endsWith(".zstd") ? decompress(bytes) : bytes;
  const lines = new TextDecoder().decode(expanded).trim().split(/\r?\n/);
  const header = object(readJson(lines[0]));
  if (header.type !== "session" || !str(header.id)) throw new Error("找不到 DSH 会话头");
  if (header.version !== 0 && header.version !== 4) throw new Error("暂不支持 DSH 日志版本 " + String(header.version));

  const timeline = new Timeline();
  const deltas = new Map<string, string[]>();
  const finishedSteps = new Set<string>();
  let title = "";
  let lastAt = timestamp(header.createdAt);
  for (let index = 1; index < lines.length; index++) {
    const decoded = readJson(lines[index]);
    if (decoded === undefined) {
      if (index === lines.length - 1) break;
      throw new Error("DSH 会话日志中间有损坏的 JSON 记录");
    }
    const row = object(decoded);
    const data = object(row.data);
    const step = stepId(data);
    const at = timestamp(row.time);
    lastAt = at ?? lastAt;

    if (row.type === "session/title") title = str(data.title) || title;
    if (row.type === "user/message") readChatMessage(timeline, data, str(data.id), at);
    if (row.type === "assistant/message") {
      const message = object(data.message);
      const visible = content(message.content);
      const partial = deltas.get(step)?.join("");
      if (!visible.text && partial && !finishedSteps.has(step)) {
        message.content = [{ type: "text", text: partial }, ...(Array.isArray(message.content) ? message.content : [])];
      }
      readChatMessage(timeline, message, str(message.id), at);
      finishedSteps.add(step);
      deltas.delete(step);
    }
    if (row.type === "tool/call" && str(data.callId)) {
      timeline.call({ id: str(data.callId), name: str(data.name) || "工具调用", input: toolValue(data.arguments) });
    }
    if (row.type === "tool/result") {
      const message = object(data.message);
      readChatMessage(timeline, { ...message, type: "tool_result", tool_call_id: message.tool_call_id ?? data.callId,
        content: message.content ?? data.content ?? data.output }, str(message.id), at);
    }
    if (row.type === "text-chunks" || row.type === "assistant/chunk") {
      const chunk = object(data.chunk);
      const text = row.type === "text-chunks" && Array.isArray(data.texts)
        ? data.texts.map(str).join("")
        : (chunk.type === "text-delta" || chunk.type === "text") ? str(chunk.delta ?? chunk.textDelta ?? chunk.text) : "";
      if (text && !finishedSteps.has(step)) {
        const previous = deltas.get(step) ?? [];
        previous.push(text);
        deltas.set(step, previous);
      }
    }
  }
  for (const partial of deltas.values()) timeline.message("assistant", content(partial.join("")), "", lastAt);
  const messages = timeline.finish();
  return messages.length ? [makeSession("dsh", str(header.id), {
    title, project: str(header.cwd), updatedAt: lastAt ?? modifiedAt,
  }, messages)] : [];
}
