import type { Message, Session, Subagent, ToolRecord } from "../model.js";
import { key, list, object, readJson, str, timestamp, toolValue } from "./common.js";
import type { Entry, Timeline } from "./common.js";

const sessionId = (id: string) => "codex-" + key(id);
const origins = new WeakMap<Session, { parent: string; at?: number }>();
const launches = new WeakMap<ToolRecord, string[]>();
const seenLaunches = new WeakMap<Timeline, Set<string>>();

export function codexSpawnSource(meta: Entry): Entry {
  return object(object(object(readJson(meta.source)).subagent).thread_spawn);
}

export function rememberCodexOrigin(session: Session, meta: Entry): void {
  const parent = str(codexSpawnSource(meta).parent_thread_id);
  if (parent) origins.set(session, { parent: sessionId(parent), at: timestamp(meta.created_at_ms ?? meta.created_at ?? meta.timestamp) });
}

export function recordCodexLaunch(timeline: Timeline, item: Entry, at?: number): boolean {
  let targets: unknown[];
  if (item.type === "subAgentActivity" && item.kind === "started") {
    targets = [item.agentThreadId];
  } else if (item.type === "collabAgentToolCall" && (item.tool === "spawnAgent" || item.tool === "spawn_agent")) {
    targets = list(item.receiverThreadIds ?? item.receiver_thread_ids);
  } else if (item.type === "collab_agent_spawn_end") {
    targets = [item.new_thread_id ?? item.new_agent_id];
  } else return false;

  const ids = targets.map(str).filter(Boolean).map(sessionId);
  if (!ids.length) return false;
  const seen = seenLaunches.get(timeline) ?? new Set<string>();
  seenLaunches.set(timeline, seen);
  const started = ids.filter((id) => !seen.has(id));
  if (!started.length) return true;
  for (const id of started) seen.add(id);
  const launch: ToolRecord = {
    id: "codex-spawn:" + (str(item.id) || str(item.call_id) || started.join(",")),
    name: "启动子代理", input: toolValue(item.prompt),
  };
  launches.set(launch, started);
  timeline.activity(launch, at);
  return true;
}

export function codexChildren(sessions: Map<string, Session>): { byParent: Map<string, Session[]>; nested: Set<string> } {
  const byParent = new Map<string, Session[]>();
  const nested = new Set<string>();
  for (const session of sessions.values()) {
    const origin = origins.get(session);
    if (!origin || !sessions.has(origin.parent)) continue;
    const visited = new Set([session.id]);
    let parent = origin.parent;
    while (parent && !visited.has(parent)) {
      visited.add(parent);
      const ancestor = sessions.get(parent);
      parent = ancestor ? origins.get(ancestor)?.parent ?? "" : "";
    }
    if (parent) continue;
    const children = byParent.get(origin.parent) ?? [];
    children.push(session);
    byParent.set(origin.parent, children);
    nested.add(session.id);
  }
  return { byParent, nested };
}

export function placeCodexChildren(
  messages: Message[], children: Session[], load: (session: Session) => Session,
): Message[] {
  const remaining = new Map(children.map((child) => [child.id, child]));
  const branch = (child: Session): Subagent => ({ id: child.id, title: child.title, messages: load(child).messages });
  const result = messages.map((message) => {
    const subagents: Subagent[] = [];
    for (const tool of message.tools) for (const id of launches.get(tool) ?? []) {
      const child = remaining.get(id);
      if (!child) continue;
      remaining.delete(id);
      subagents.push(branch(child));
    }
    return subagents.length ? { ...message, subagents } : message;
  });
  for (const child of Array.from(remaining.values()).sort((a, b) => (origins.get(a)?.at ?? 0) - (origins.get(b)?.at ?? 0))) {
    const at = origins.get(child)?.at;
    const next = at === undefined ? -1 : result.findIndex((message) => message.at !== undefined && message.at > at);
    const id = "subagent:" + child.id;
    result.splice(next < 0 ? result.length : next, 0, {
      id, role: "assistant", at, text: "", attachments: [],
      tools: [{ id, name: "子代理活动" }], subagents: [branch(child)],
    });
  }
  return result;
}
