import type { Harness, Message, MessageLink, MessageLocation, Session, Share, Subagent } from "../../src/model.js";
import { locateMessages } from "../../src/search.js";
import { localizedLabel, t } from "./i18n.js";

type Position = { ordinal: number; hasBody: boolean; previousBody: number; nextBody: number };
type Branch = { id: string; title: string; messageId: string; at?: number; position: Position };
export type Scope = { items: Message[]; path: Branch[]; positions: Position[] };
export type Choice = {
  sessionId: string; sessionTitle: string; harness: Harness; path: Branch[]; message: Message; position: Position;
  includeTools: boolean;
};

export const hasBody = (message: Message) => Boolean(message.text.trim() || message.attachments.length);

export function positions(items: Message[]): Position[] {
  let previousBody = -1;
  const result = items.map((message, ordinal) => {
    const position = { ordinal, hasBody: hasBody(message), previousBody, nextBody: -1 };
    if (position.hasBody) previousBody = ordinal;
    return position;
  });
  let nextBody = -1;
  for (let index = result.length - 1; index >= 0; index--) {
    result[index].nextBody = nextBody;
    if (result[index].hasBody) nextBody = index;
  }
  return result;
}

export function locationOf(path: Branch[], messageId: string): MessageLocation {
  return { messageId, branch: path.map(({ id }) => id) };
}

export function choiceKey(sessionId: string, { branch, messageId }: MessageLocation): string {
  return JSON.stringify([sessionId, ...branch, messageId]);
}

function addChoice(next: Map<string, Choice>, owner: Session, scope: Scope, index: number, key: string): void {
  if (next.has(key)) return;
  next.set(key, {
    sessionId: owner.id, sessionTitle: owner.title, harness: owner.harness, path: scope.path,
    message: scope.items[index], position: scope.positions[index], includeTools: true,
  });
}

export function saveChoices(previous: Map<string, Choice>, owner: Session, scope: Scope, indices: number[], checked: boolean): Map<string, Choice> {
  const next = new Map(previous);
  for (const index of indices) {
    const message = scope.items[index];
    const key = choiceKey(owner.id, locationOf(scope.path, message.id));
    if (!checked) next.delete(key);
    else addChoice(next, owner, scope, index, key);
  }
  return next;
}

function applySubagentChoices(next: Map<string, Choice>, owner: Session, scope: Scope, index: number, checked: boolean): void {
  const parent = scope.items[index];
  for (const child of parent.subagents ?? []) {
    const path = [...scope.path, {
      id: child.id, title: child.title, messageId: parent.id, at: parent.at, position: scope.positions[index],
    }];
    applyScopeChoices(next, owner, { items: child.messages, path, positions: positions(child.messages) }, checked);
  }
}

function applyScopeChoices(next: Map<string, Choice>, owner: Session, scope: Scope, checked: boolean): void {
  scope.items.forEach((message, index) => {
    const key = choiceKey(owner.id, locationOf(scope.path, message.id));
    if (checked) addChoice(next, owner, scope, index, key);
    else next.delete(key);
    applySubagentChoices(next, owner, scope, index, checked);
  });
}

export function selectAll(previous: Map<string, Choice>, owner: Session): Map<string, Choice> {
  const next = new Map(previous);
  applyScopeChoices(next, owner, { items: owner.messages, path: [], positions: positions(owner.messages) }, true);
  return next;
}

export function sessionFullySelected(selected: Map<string, Choice>, owner: Session): boolean {
  for (const { location } of locateMessages(owner.messages)) {
    if (!selected.has(choiceKey(owner.id, location))) return false;
  }
  return owner.messages.length > 0;
}

export function selectSubagents(previous: Map<string, Choice>, owner: Session, scope: Scope, index: number, checked: boolean): Map<string, Choice> {
  const next = new Map(previous);
  applySubagentChoices(next, owner, scope, index, checked);
  return next;
}

export function subagentsSelected(selected: Map<string, Choice>, sessionId: string, scope: Scope, index: number): boolean {
  const childrenSelected = (children: Subagent[], branch: string[]): boolean => children.every((child) => {
    const path = [...branch, child.id];
    return child.messages.every((message) => selected.has(choiceKey(sessionId, { branch: path, messageId: message.id }))
      && childrenSelected(message.subagents ?? [], path));
  });
  const children = scope.items[index].subagents ?? [];
  return Boolean(children.length) && childrenSelected(children, scope.path.map(({ id }) => id));
}

export type QueryGroup = { query: number; answers: number[] };

export function queryGroups(items: Message[], links?: Record<string, MessageLink>): QueryGroup[] {
  const groups: QueryGroup[] = [];
  const byId = new Map<string, QueryGroup>();
  const byTurn = new Map<string, QueryGroup[]>();
  let pending: QueryGroup[] = [];
  let answered = false;
  items.forEach((message, index) => {
    if (!hasBody(message)) return;
    const link = links?.[message.id];
    if (message.role === "user") {
      const group: QueryGroup = { query: index, answers: [] };
      groups.push(group);
      byId.set(message.id, group);
      if (link?.turnId) {
        const turn = byTurn.get(link.turnId) ?? [];
        turn.push(group);
        byTurn.set(link.turnId, turn);
      }
      if (answered) pending = [];
      pending.push(group);
      answered = false;
    } else {
      const direct = link?.queryId ? byId.get(link.queryId) : undefined;
      const turn = link?.turnId ? byTurn.get(link.turnId) : undefined;
      const recipients = direct ? [direct] : turn ?? pending;
      for (const group of recipients) group.answers.push(index);
      const latest = pending.at(-1);
      if (latest && recipients.includes(latest)) answered = true;
    }
  });
  return groups;
}

export function selectQuery(previous: Map<string, Choice>, owner: Session, scope: Scope,
  groups: QueryGroup[], group: QueryGroup, checked: boolean): Map<string, Choice> {
  const indices = [group.query, ...group.answers];
  if (checked) return saveChoices(previous, owner, scope, indices, true);
  const sharedAnswers = new Set(groups.filter((other) => other !== group && previous.has(
    choiceKey(owner.id, locationOf(scope.path, scope.items[other.query].id)),
  )).flatMap((other) => other.answers));
  return saveChoices(previous, owner, scope, indices.filter((index) => !sharedAnswers.has(index)), false);
}
export function contextIndices(scope: Scope, index: number): number[] {
  const { previousBody, nextBody } = scope.positions[index];
  return [previousBody, nextBody].filter((value) => value >= 0);
}

// Keep the original message intact. Only use the request for labels and summaries.
export function requestText(message: Message): string {
  const text = message.text.trim();
  if (message.role !== "user" || !/^# Files mentioned by the user:[ \t]*(?:\r?\n|$)/i.test(text)) return text;
  const marker = /^#{1,3} My request(?: for Codex)?:[ \t]*/im.exec(text);
  return marker ? text.slice(marker.index + marker[0].length).trim() : "";
}

export function messageLabel(message: Message): string {
  const line = requestText(message).split(/\r?\n/, 1)[0]
    .replace(/!\[([^\]]*)\]\(cross-session-image:[a-f0-9]{32}\)/g, "$1")
    .replace(/^#{1,6}\s+/, "").replace(/^\*\*(.+)\*\*$/, "$1").trim();
  return line.slice(0, 120) || localizedLabel(message.attachments[0]?.name || message.tools[0]?.name || "") ||
    (message.role === "user" ? t("用户提问", "User prompt") : t("子代理活动", "Subagent activity"));
}

export function groupChoices(chosen: Map<string, Choice>): Choice[][] {
  const groups = new Map<string, Choice[]>();
  for (const item of chosen.values()) {
    const group = groups.get(item.sessionId) ?? [];
    if (!group.length) groups.set(item.sessionId, group);
    group.push(item);
  }
  return Array.from(groups.values());
}

type DraftMessage = { position: Position; at?: number; choice?: Choice; branches: Map<string, DraftBranch> };
type DraftBranch = { id: string; title: string; messages: Map<string, DraftMessage> };

function draftMessage(messages: Map<string, DraftMessage>, id: string, position: Position, at?: number): DraftMessage {
  const existing = messages.get(id);
  if (existing) return existing;
  const created: DraftMessage = { position, at, branches: new Map() };
  messages.set(id, created);
  return created;
}

function shareMessages(draft: Map<string, DraftMessage>): Message[] {
  return Array.from(draft).sort(([, a], [, b]) => a.position.ordinal - b.position.ordinal).map(([id, entry]) => {
    const choice = entry.choice;
    const message: Message = choice?.message ?? { id, at: entry.at, role: "assistant", text: "", attachments: [], tools: [] };
    const subagents = Array.from(entry.branches.values(), ({ id, title, messages }) => ({ id, title, messages: shareMessages(messages) }));
    return { ...message, tools: choice?.includeTools ? message.tools : [], subagents: subagents.length ? subagents : undefined };
  });
}

export function toShare(chosen: Map<string, Choice>): Share {
  const sessions = groupChoices(chosen).map((choices) => {
    const root = new Map<string, DraftMessage>();
    for (const choice of choices) {
      let level = root;
      for (const step of choice.path) {
        const anchor = draftMessage(level, step.messageId, step.position, step.at);
        const branch = anchor.branches.get(step.id) ?? { id: step.id, title: step.title, messages: new Map() };
        anchor.branches.set(step.id, branch);
        level = branch.messages;
      }
      draftMessage(level, choice.message.id, choice.position, choice.message.at).choice = choice;
    }
    const messages = shareMessages(root);
    const first = messages.find(hasBody);
    return { title: (first ? messageLabel(first) : localizedLabel(choices[0].sessionTitle)).slice(0, 160), harness: choices[0].harness, messages };
  });
  return { version: 1, title: sessions.length === 1 ? sessions[0].title : t("会话分享", "Shared sessions"), sessions };
}
