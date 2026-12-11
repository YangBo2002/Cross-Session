import { readFile, readdir, stat } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Session } from "../model.js";
import { content, list, makeSession, object, readChatMessage, readJson, role, str, tableExists, Timeline, timestamp, toolValue } from "./common.js";
import type { Entry } from "./common.js";

async function fileJson(path: string): Promise<unknown> {
  const decoded = readJson(await readFile(path, "utf8"));
  if (decoded === undefined) throw new Error("QwenPaw JSON 记录无法读取");
  return decoded;
}

async function* snapshotFiles(path: string): AsyncGenerator<string> {
  for (const file of await readdir(path, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  })) {
    if (file.name.startsWith(".")) continue;
    const location = join(path, file.name);
    if (file.isDirectory()) yield* snapshotFiles(location);
    if (file.isFile() && file.name.endsWith(".json")) yield location;
  }
}

function snapEntry(value: unknown): Entry {
  const item = object(value);
  if (item.role) return item;
  for (const key of ["message", "msg", "data", "__value__"]) {
    const wrapped = object(item[key]);
    if (wrapped.role) return wrapped;
  }
  return {};
}

function snapshotMessages(value: unknown): Entry[] {
  if (Array.isArray(value)) {
    const direct = value.map(snapEntry).filter((entry) => role(entry.role) || entry.role === "tool");
    if (direct.length) return direct;
  }
  const children = Array.isArray(value) ? value : Object.values(object(value));
  let longest: Entry[] = [];
  for (const child of children) {
    if (!child || typeof child !== "object") continue;
    const candidate = snapshotMessages(child);
    if (candidate.length > longest.length) longest = candidate;
  }
  return longest;
}

function history(workspace: string): Map<string, { timeline: Timeline; updatedAt?: number }> {
  const result = new Map<string, { timeline: Timeline; updatedAt?: number }>();
  const db = new DatabaseSync(join(workspace, "history.db"), { readOnly: true });
  try {
    if (!tableExists(db, "conversation_history")) throw new Error("找不到 QwenPaw conversation_history 表");
    for (const row of db.prepare("SELECT * FROM conversation_history ORDER BY seq").iterate()) {
      const id = str(row.session_id);
      if (!id) continue;
      const state = result.get(id) ?? { timeline: new Timeline() };
      result.set(id, state);
      const at = timestamp(row.created_at);
      state.updatedAt = at ?? state.updatedAt;
      if (row.kind === "tool_result") {
        const output = str(row.content) || readJson(row.blocks) || row.content;
        state.timeline.result(str(row.tool_call_id) || String(row.seq), toolValue(output), row.tool_state === "error" || row.tool_state === "failed", str(row.name));
        continue;
      }
      const decoded = readJson(row.blocks);
      const blocks = Array.isArray(decoded) ? decoded : list(object(decoded).content);
      const value = blocks.length && !content(blocks).text && str(row.content)
        ? [{ type: "text", text: row.content }, ...blocks]
        : blocks.length ? blocks : row.content;
      readChatMessage(state.timeline, { role: row.role, content: value }, String(row.seq), at);
    }
    return result;
  } finally {
    db.close();
  }
}

export async function readQwenPaw(
  path: string,
  modifiedAt: number,
  report: (path: string, error: unknown) => void = () => {},
): Promise<Session[]> {
  const isFile = (await stat(path)).isFile();
  const isSnapshot = isFile && basename(path) !== "history.db" && basename(path) !== "chats.json";
  const workspace = isFile ? dirname(path) : path;
  const project = basename(workspace);
  const snapshotsRoot = join(workspace, "sessions");
  const chatsLocation = join(workspace, "chats.json");
  const index = !isSnapshot ? await fileJson(chatsLocation).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") report(chatsLocation, error);
    return undefined;
  }) : undefined;
  const chats = list(object(index).chats ?? index).map(object);
  const byId = new Map(chats.map((chat) => [str(chat.session_id) || str(chat.id), chat]));
  const sessions = new Map<string, Session>();
  const database = !isSnapshot && Boolean(await stat(join(workspace, "history.db")).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }));
  let persisted: ReturnType<typeof history> | undefined;
  if (database) {
    try {
      persisted = history(workspace);
    } catch (error) {
      report(join(workspace, "history.db"), error);
    }
  }
  if (persisted) {
    for (const [id, state] of persisted) {
      const messages = state.timeline.finish();
      if (!messages.length) continue;
      const chat = byId.get(id);
      sessions.set(id, makeSession("qwenpaw", workspace + ":" + id, {
        title: str(chat?.title) || str(chat?.name), project, updatedAt: state.updatedAt ?? modifiedAt,
      }, messages));
    }
  }
  for await (const file of isSnapshot ? [path] : snapshotFiles(snapshotsRoot)) {
    const fileKey = relative(snapshotsRoot, file).replace(/\.json$/, "");
    const stem = basename(file, ".json");
    const chat = chats.find((chat) => {
      const id = str(chat.session_id) || str(chat.id);
      return id && (stem === id || stem.endsWith("_" + id));
    });
    const snapshot = await fileJson(file).catch((error) => {
      if (isSnapshot) throw error;
      report(file, error);
      return undefined;
    });
    if (snapshot === undefined) continue;
    const metadata = object(snapshot);
    const id = str(chat?.session_id) || str(chat?.id) || str(metadata.session_id) || (isSnapshot ? stem : fileKey);
    if (sessions.has(id)) continue;
    const timeline = new Timeline();
    for (const message of snapshotMessages(snapshot)) {
      readChatMessage(timeline, message, str(message.id), timestamp(message.timestamp ?? message.created_at));
    }
    const messages = timeline.finish();
    if (!messages.length) continue;
    sessions.set(id, makeSession("qwenpaw", workspace + ":" + id, {
      title: str(chat?.title) || str(chat?.name) || str(metadata.title), project,
      updatedAt: timestamp(chat?.updated_at) ?? (await stat(file)).mtimeMs,
    }, messages));
  }
  return Array.from(sessions.values());
}
