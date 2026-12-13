import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { Decompress } from "fzstd";
import { Readable } from "node:stream";
import { noteImage, prepareImages } from "../images.js";
import { createInterface } from "node:readline";
import type { DatabaseSync } from "node:sqlite";
import type { Attachment, Harness, Message, Session, ToolRecord } from "../model.js";

export type Entry = Record<string, unknown>;
export type ReadSource = (path: string, modifiedAt: number, report?: (path: string, error: unknown) => void) =>
  Promise<Session[]> | Session[];
export type Content = Pick<Message, "text" | "attachments">;

export function object(value: unknown): Entry {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Entry : {};
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function readJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

export function timestamp(value: unknown): number | undefined {
  const time = typeof value === "number" ? (value < 1e12 ? value * 1000 : value) : Date.parse(str(value));
  return Number.isFinite(time) ? time : undefined;
}

export function role(value: unknown): Message["role"] | undefined {
  return value === "user" || value === "assistant" ? value : undefined;
}

function nameOf(block: Entry): string {
  const source = object(block.source);
  return str(block.name) || str(block.filename) || str(block.fileName) || str(source.filename) ||
    (/image/i.test(str(block.type)) ? "图片" : "附件");
}

export function content(value: unknown): Content {
  if (typeof value === "string") return { text: value, attachments: [] };
  const texts: string[] = [];
  const attachments: Message["attachments"] = [];
  for (const element of list(value)) {
    const block = object(element);
    const type = str(block.type);
    if (typeof element === "string") {
      texts.push(element);
    } else if (["text", "input_text", "output_text", "text-delta", "markdown"].includes(type)) {
      if (typeof block.text === "string") texts.push(block.text);
    } else if (["file", "image", "localImage", "local_image", "input_image", "image_url", "input_file", "document", "attachment", "audio", "video"].includes(type)) {
      const source = object(block.source);
      const mediaType = str(block.mime) || str(block.media_type) || str(source.media_type) || type;
      const attachment: Attachment = { name: nameOf(block), type: mediaType };
      if (/image/i.test(type) || mediaType.startsWith("image/")) {
        const inline = str(source.data) && str(source.media_type)
          ? "data:" + str(source.media_type) + ";base64," + str(source.data)
          : "";
        const url = str(block.path) || str(block.url) || str(block.image_url) || str(object(block.image_url).url) ||
          str(source.path) || str(source.url) || inline;
        noteImage(attachment, url);
      }
      attachments.push(attachment);
    }
  }
  return { text: texts.join("\n"), attachments };
}

export function toolValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const visible = content(value).text;
    if (visible) return visible;
  }
  if (value === undefined || value === null) return undefined;
  return JSON.stringify(value, null, 2);
}

// Codex can concatenate separately compressed frames, including one frame per record.
async function* zstdChunks(path: string) {
  const blocks: Buffer[] = [];
  const decoder = new Decompress((bytes) => { if (bytes.length) blocks.push(Buffer.from(bytes)); });
  for await (const chunk of createReadStream(path)) {
    decoder.push(chunk);
    yield* blocks;
    blocks.length = 0;
  }
  decoder.push(new Uint8Array(), true);
  yield* blocks;
}

export async function* jsonLines(path: string, include?: (line: string) => boolean): AsyncGenerator<Entry> {
  const stream = /\.zst(?:d)?$/.test(path) ? Readable.from(zstdChunks(path)) : createReadStream(path);
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  let malformed = false;
  try {
    for await (const line of reader) {
      if ((include && !include(line)) || !line.trim()) continue;
      if (malformed) throw new Error("会话日志中间有损坏的 JSON 记录");
      const row = readJson(line);
      if (row === undefined) {
        malformed = true;
        continue;
      }
      yield object(row);
    }
  } finally {
    reader.close();
    stream.destroy();
  }
}

export function key(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

export function makeSession(
  harness: Harness,
  nativeId: string,
  meta: { title?: string; project?: string; updatedAt: number; messageLinks?: Session["messageLinks"] },
  messages: Message[],
): Session {
  for (const message of messages) prepareImages(message, meta.project || "");
  const title = meta.title?.trim() || messages.find((message) => message.role === "user" && message.text.trim())?.text
    .trim().split("\n", 1)[0].slice(0, 100) || "未命名会话";
  return {
    id: harness + "-" + key(nativeId),
    harness,
    title,
    project: meta.project || "",
    updatedAt: Math.max(meta.updatedAt, messages.at(-1)?.at ?? 0),
    messages,
    ...(meta.messageLinks && { messageLinks: meta.messageLinks }),
  };
}

export function tableExists(db: DatabaseSync, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table));
}

export function columns(db: DatabaseSync, table: string): Set<string> {
  return new Set(db.prepare("SELECT name FROM pragma_table_info(?)").all(table).map((row) => str(row.name)));
}

/** Tool results update their original call even when another message arrived in between. */
export class Timeline {
  readonly messages: Message[] = [];
  private readonly calls = new Map<string, ToolRecord>();
  private readonly ids = new Set<string>();
  private pending: ToolRecord[] = [];
  private count = 0;

  message(kind: Message["role"], value: Content, id: string, at?: number, tools: ToolRecord[] = []): void {
    if (kind === "user") this.flush();
    if (!value.text.trim() && !value.attachments.length && !tools.length && !(kind === "assistant" && this.pending.length)) return;
    const messageId = id || this.nextId();
    if (this.ids.has(messageId)) return;
    this.ids.add(messageId);
    const owned = kind === "assistant" ? this.pending : [];
    if (kind === "assistant") this.pending = [];
    for (const tool of tools) this.attach(tool, owned);
    this.messages.push({ ...value, id: messageId, role: kind, at, tools: owned });
  }

  call(tool: ToolRecord): void {
    this.attach(tool, this.pending);
  }

  activity(tool: ToolRecord, at?: number): void {
    this.flush();
    this.message("assistant", { text: "", attachments: [] }, "", at, [tool]);
  }

  result(id: string, output?: string, failed?: boolean, name?: string): void {
    id ||= this.nextId();
    const existing = this.calls.get(id);
    if (existing) {
      if (output !== undefined) existing.output = output;
      if (failed !== undefined) existing.failed = failed;
      if (name && existing.name === "工具调用") existing.name = name;
      return;
    }
    this.call({ id, name: name || "工具调用", output, failed });
  }

  finish(): Message[] {
    this.flush();
    return this.messages;
  }

  private attach(tool: ToolRecord, owner: ToolRecord[]): void {
    const existing = this.calls.get(tool.id);
    if (existing) {
      if (tool.name && existing.name === "工具调用") existing.name = tool.name;
      if (tool.input !== undefined) existing.input = tool.input;
      if (tool.output !== undefined) existing.output = tool.output;
      if (tool.failed !== undefined) existing.failed = tool.failed;
      return;
    }
    this.calls.set(tool.id, tool);
    owner.push(tool);
  }

  private nextId(): string {
    let id: string;
    do {
      id = "cross-session:" + ++this.count;
    } while (this.ids.has(id));
    return id;
  }

  private flush(): void {
    if (!this.pending.length) return;
    const id = this.nextId();
    this.ids.add(id);
    this.messages.push({ id, role: "assistant", text: "", attachments: [], tools: this.pending });
    this.pending = [];
  }
}

export function readChatMessage(timeline: Timeline, message: Entry, id: string, at?: number): void {
  const kind = role(message.role);
  const callId = str(message.tool_call_id) || str(message.toolCallId) || str(message.call_id);
  const explicitResult = message.role === "tool" || message.role === "function" || message.role === "tool_result"
    || message.type === "tool_result" || message.type === "tool-result" || message.type === "toolResult" || message.type === "function_call_output";
  let resultBlocks = false;
  const tools: ToolRecord[] = [];
  for (const element of list(message.tool_calls ?? message.toolCalls)) {
    const call = object(element);
    const data = object(call.function);
    const callId = str(call.id) || str(call.callId);
    if (callId) tools.push({ id: callId, name: str(data.name) || str(call.name) || "工具调用", input: toolValue(data.arguments ?? call.arguments ?? call.input) });
  }
  for (const element of list(message.content)) {
    const block = object(element);
    const type = str(block.type);
    const blockId = str(block.id) || str(block.tool_call_id) || str(block.toolCallId);
    if (blockId && (type === "tool_call" || type === "tool_use" || type === "tool-call")) {
      tools.push({ id: blockId, name: str(block.name) || "工具调用", input: toolValue(block.input ?? block.arguments) });
    }
    if (type === "tool_result" || type === "tool-result" || type === "tool_response") {
      resultBlocks = true;
      timeline.result(str(block.tool_use_id) || str(block.toolCallId) || str(block.tool_call_id) || callId || blockId,
        toolValue(block.content ?? block.output ?? block.result), Boolean(block.is_error ?? block.isError), str(block.name));
    }
  }
  if (explicitResult) {
    const failed = message.is_error ?? message.isError;
    if (!resultBlocks) timeline.result(callId || id, toolValue(message.content ?? message.output ?? message.result),
      typeof failed === "boolean" ? failed : undefined, str(message.name));
  } else if (kind) timeline.message(kind, content(message.content), id, at, tools);
}
