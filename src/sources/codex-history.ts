import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MessageLink, Session } from "../model.js";
import { columns, makeSession, object, readJson, str, tableExists, Timeline, timestamp } from "./common.js";
import type { Entry } from "./common.js";
import { codexEvent, codexTitle } from "./jsonl.js";
import { rememberCodexOrigin } from "./codex-relations.js";
import { linkCodexImages } from "./codex-images.js";

export const codexHistoryFile = /^thread_history_\d+\.sqlite$/;
export const codexRolloutFile = /^rollout-.*\.jsonl(?:\.zst(?:d)?)?$/;

export function codexRolloutIds(path: string): { threadId: string; continuationId?: string } | undefined {
  const match = /([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:_([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}))?\.jsonl(?:\.zst(?:d)?)?$/i.exec(basename(path));
  if (match) return { threadId: match[1], continuationId: match[2] };
  return undefined;
}

function readThreadMetadata(path: string): Map<string, Entry> | undefined {
  const statePath = join(dirname(path), "state_5.sqlite");
  if (!existsSync(statePath)) return undefined;
  const db = new DatabaseSync(statePath, { readOnly: true });
  try {
    if (!tableExists(db, "threads")) return undefined;
    return new Map(db.prepare("SELECT * FROM threads").all().map((row) => [str(row.id), row]));
  } finally {
    db.close();
  }
}

const detailSources = new WeakMap<Session, { path: string; modifiedAt: number; threadId: string; rollouts: string[] }>();

export function readCodexHistory(path: string, modifiedAt: number, report?: (path: string, error: unknown) => void,
  rollouts?: Map<string, string[]>): Session[] {
  return projectHistory(path, modifiedAt, undefined, report, rollouts);
}

export function loadCodexDetail(summary: Session): Session {
  const source = detailSources.get(summary);
  if (!source) return summary;
  const detail = projectHistory(source.path, source.modifiedAt, source.threadId)[0];
  if (!detail) return summary;
  linkCodexImages(detail, source.rollouts);
  return detail;
}

function projectHistory(
  path: string,
  modifiedAt: number,
  threadId?: string,
  report?: (path: string, error: unknown) => void,
  rollouts?: Map<string, string[]>,
): Session[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (!tableExists(db, "thread_items")) throw new Error("找不到 Codex 分页历史的 thread_items 表");
    const available = columns(db, "thread_items");
    if (!["thread_id", "item_json", "item_type", "rollout_ordinal"].every((column) => available.has(column))) {
      throw new Error("暂不支持该 Codex 分页历史结构");
    }
    let metadata: Map<string, Entry> | undefined;
    try {
      metadata = readThreadMetadata(path);
    } catch (error) {
      report?.(join(dirname(path), "state_5.sqlite"), error);
    }
    const time = available.has("created_at_ms") ? "created_at_ms" : "null";
    const turn = available.has("turn_id") ? "turn_id" : "null";
    const typeFilter = threadId
      ? "('userMessage','agentMessage','commandExecution','imageGeneration','mcpToolCall','dynamicToolCall',"
        + "'fileChange','webSearch','functionCallOutput','collabAgentToolCall','subAgentActivity')"
      : "('userMessage','agentMessage','imageGeneration')";
    // Image generation stores the pixels again alongside a separate saved file.
    // Keep the saved path in the index and only read pixels when an image is opened or shared.
    const query = "SELECT " + time + " AS created_at, " + turn + " AS turn, "
      + "CASE WHEN item_type = 'imageGeneration' AND json_valid(item_json) "
      + "THEN json_remove(item_json, '$.result') ELSE item_json END AS item "
      + "FROM thread_items WHERE item_type IN " + typeFilter + " AND thread_id IN (?, ?) "
      + "ORDER BY rollout_ordinal, CASE WHEN thread_id = ? THEN 0 ELSE 1 END";
    const statement = db.prepare(query);
    const ids = threadId ? [threadId] : metadata ? Array.from(metadata.keys()) : db.prepare(
      "SELECT DISTINCT thread_id FROM thread_items",
    ).all().map((row) => str(row.thread_id));
    const result: Session[] = [];
    for (const id of ids) {
      if (!id) continue;
      const meta = metadata?.get(id) ?? {};
      const rollout = codexRolloutIds(str(meta.rollout_path));
      // A migrated rollout continues the original projection under a second storage ID.
      // Ordinals span both parts, while metadata and the exported session keep the original ID.
      const suffix = rollout?.threadId === id ? rollout.continuationId : undefined;
      const continuation = suffix && !metadata?.has(suffix) ? suffix : id;
      const timeline = new Timeline();
      const links = new Map<string, MessageLink>();
      for (const row of statement.iterate(id, continuation, continuation)) {
        const item = object(readJson(row.item));
        codexEvent(timeline, item, timestamp(row.created_at));
        const turnId = str(row.turn);
        const itemId = str(item.id);
        const needsTurn = item.type === "userMessage" || (threadId && (item.type === "agentMessage" || item.type === "imageGeneration"));
        if (turnId && itemId && needsTurn) {
          links.set(itemId, { turnId });
        }
      }
      const messages = timeline.finish();
      if (!messages.length) continue;
      const session = makeSession("codex", id, {
        title: codexTitle(meta), project: str(meta.cwd),
        updatedAt: timestamp(meta.updated_at_ms ?? meta.updated_at) ?? messages.at(-1)?.at ?? modifiedAt,
        messageLinks: links.size ? Object.fromEntries(links) : undefined,
      }, messages);
      rememberCodexOrigin(session, meta);
      if (!threadId) {
        const files = new Set(rollouts?.get(id));
        const recorded = str(meta.rollout_path);
        if (recorded && codexRolloutFile.test(basename(recorded)) && (!rollout || rollout.threadId === id)
          && messages.some((m) => m.role === "user" && m.attachments.some((a) => a.imageId && !a.inline))) {
          // A standalone SQLite import may not include sessions/ as a scan root.
          const base = recorded.replace(/\.zstd?$/, "");
          for (const candidate of [base, base + ".zst", base + ".zstd"]) {
            if (!files.has(candidate) && existsSync(candidate)) files.add(candidate);
          }
        }
        const paths = [...files];
        linkCodexImages(session, paths);
        detailSources.set(session, { path, modifiedAt, threadId: id, rollouts: paths });
      }
      result.push(session);
    }
    return result;
  } finally {
    db.close();
  }
}
