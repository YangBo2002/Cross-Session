import { DatabaseSync } from "node:sqlite";
import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { MessageLink, Session, ToolRecord } from "../model.js";
import { columns, list, makeSession, object, readChatMessage, readJson, role, str, tableExists, Timeline, timestamp, toolValue, content } from "./common.js";
import type { Entry } from "./common.js";

function jsonContent(value: unknown): unknown {
  const parsed = readJson(value);
  return Array.isArray(parsed) && parsed.some((block) => typeof object(block).type === "string") ? parsed : value;
}

export function readHermes(path: string, modifiedAt: number): Session[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (!tableExists(db, "sessions") || !tableExists(db, "messages")) throw new Error("找不到 Hermes 会话和消息表");
    const result: Session[] = [];
    const timelines = new Map<string, Timeline>();
    for (const row of db.prepare("SELECT * FROM messages ORDER BY session_id, id").iterate()) {
      const id = str(row.session_id);
      if (!id) continue;
      const timeline = timelines.get(id) ?? new Timeline();
      timelines.set(id, timeline);
      readChatMessage(timeline, {
        ...row, content: jsonContent(row.content), name: row.tool_name,
        tool_calls: readJson(row.tool_calls),
      }, row.id === null || row.id === undefined ? "" : String(row.id), timestamp(row.timestamp ?? row.created_at));
    }
    for (const row of db.prepare("SELECT * FROM sessions").iterate()) {
      const id = str(row.id);
      const messages = timelines.get(id)?.finish() ?? [];
      if (!messages.length) continue;
      result.push(makeSession("hermes", path + ":" + id, {
        title: str(row.title), project: str(row.cwd) || str(row.project_path),
        updatedAt: timestamp(row.last_activity_at ?? row.ended_at ?? row.started_at) ?? modifiedAt,
      }, messages));
    }
    return result;
  } finally {
    db.close();
  }
}

function zcodeImageParts(path: string, sessionId: string): (part: Entry) => Entry {
  const dbDirectory = dirname(path);
  const root = basename(dbDirectory) === "db" ? dirname(dbDirectory) : dbDirectory;
  let artifacts: Map<string, string> | undefined;

  return (part) => {
    if (part.type !== "file" || !str(part.mime).startsWith("image/")) return part;
    const metadata = object(part.metadata);
    const uri = str(metadata.artifactUri) || str(part.url);
    const match = /^zcode-artifact:\/\/([a-z0-9_-]+)\/([a-z0-9_-]+)$/i.exec(uri);
    if (!match || match[1] !== sessionId) return part;
    if (!artifacts) {
      artifacts = new Map();
      const directory = join(root, "artifacts", sessionId);
      try {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          const id = /(?:^|-)(tool-result-[a-f0-9-]{36})\.(?:png|jpe?g|gif|webp|avif|txt)$/i.exec(entry.name)?.[1];
          if (!entry.isFile() || !id) continue;
          artifacts.set(id, join(directory, entry.name));
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!["ENOENT", "EACCES", "EPERM", "ENOTDIR"].includes(code ?? "")) throw error;
      }
    }
    const reference = artifacts.get(match[2]) || str(object(part.source).path) || str(metadata.originalUrl);
    return reference ? { ...part, path: reference } : part;
  };
}

export function readZcode(path: string, modifiedAt: number): Session[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (!["session", "message", "part"].every((table) => tableExists(db, table))) {
      throw new Error("找不到 ZCode 的 session、message、part 表");
    }
    const sort = (table: string) => columns(db, table).has("sequence")
      ? "sequence IS NULL, sequence, time_created, id" : "time_created, id";
    const readMessages = db.prepare("SELECT * FROM message WHERE session_id=? ORDER BY " + sort("message"));
    const readParts = db.prepare("SELECT * FROM part WHERE session_id=? ORDER BY " + sort("part"));
    const result: Session[] = [];
    for (const session of db.prepare("SELECT * FROM session").iterate()) {
      if (!session.id || session.time_deleted) continue;
      const timeline = new Timeline();
      const links = new Map<string, MessageLink>();
      const resolvePicture = zcodeImageParts(path, String(session.id));
      const parts = new Map<string, ReturnType<typeof object>[]>();
      for (const part of readParts.iterate(session.id)) {
        const id = str(part.message_id);
        const owner = parts.get(id) ?? [];
        owner.push({ ...object(readJson(part.data)), storageId: part.id });
        parts.set(id, owner);
      }
      for (const row of readMessages.iterate(session.id)) {
        const data = object(readJson(row.data));
        const kind = role(data.role);
        if (!kind) continue;
        const items = parts.get(str(row.id)) ?? [];
        const tools: ToolRecord[] = [];
        for (const part of items) {
          if (part.type !== "tool") continue;
          const state = object(part.state);
          tools.push({
            id: str(part.callID) || str(part.callId) || str(part.storageId),
            name: str(part.tool) || "工具调用",
            input: toolValue(state.input), output: toolValue(state.output ?? state.error),
            failed: state.status === "error" || undefined,
          });
        }
        const visible = items.filter((part) => !part.synthetic);
        const body = visible.length ? visible : data.content;
        const resolved = Array.isArray(body)
          ? body.map((part) => typeof part === "string" ? part : resolvePicture(object(part)))
          : body;
        const id = str(row.id);
        timeline.message(kind, content(resolved), id, timestamp(row.time_created), tools);
        const queryId = str(data.parentID);
        if (kind === "assistant" && queryId && id) links.set(id, { queryId });
      }
      const messages = timeline.finish();
      if (!messages.length) continue;
      result.push(makeSession("zcode", String(session.id), {
        title: str(session.title), project: str(session.directory), updatedAt: timestamp(session.time_updated) ?? modifiedAt,
        messageLinks: links.size ? Object.fromEntries(links) : undefined,
      }, messages));
    }
    return result;
  } finally {
    db.close();
  }
}
