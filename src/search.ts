import type { Message, MessageHit, MessageLocation } from "./model.js";

export type LocatedMessage = { message: Message; location: MessageLocation };

export const searchText = (value: string) => value.normalize("NFKC").toLocaleLowerCase();
export const searchTerms = (query: string) => searchText(query).trim().split(/\s+/).filter(Boolean);
export const locationKey = (location: MessageLocation) => JSON.stringify([...location.branch, location.messageId]);

export function* locateMessages(messages: Message[], branch: string[] = []): Generator<LocatedMessage> {
  for (const message of messages) {
    yield { message, location: { messageId: message.id, branch } };
    for (const child of message.subagents ?? []) yield* locateMessages(child.messages, [...branch, child.id]);
  }
}

export function matchesMessage(message: Message, terms: string[]): boolean {
  const text = searchText(message.text);
  return terms.some((term) => text.includes(term));
}

function excerpt(text: string, terms: string[]): Pick<MessageHit, "before" | "match" | "after"> {
  const plain = text.normalize("NFKC").replace(/\s+/g, " ").trim();
  const query = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const hit = query ? new RegExp(query, "iu").exec(plain) : null;
  const start = hit?.index ?? 0;
  const end = start + (hit?.[0].length ?? 0);
  const from = Math.max(0, start - 30);
  const to = Math.min(plain.length, end + 56);
  return {
    before: (from ? "…" : "") + plain.slice(from, start),
    match: plain.slice(start, end),
    after: plain.slice(end, to) + (to < plain.length ? "…" : ""),
  };
}

export function firstMessageHit(messages: LocatedMessage[], terms: string[]): MessageHit | undefined {
  if (!terms.length) return undefined;
  let first: LocatedMessage | undefined;
  for (const entry of messages) {
    const text = searchText(entry.message.text);
    const hits = terms.filter((term) => text.includes(term)).length;
    if (hits === terms.length) return { ...entry.location, ...excerpt(entry.message.text, terms) };
    if (hits && !first) first = entry;
  }
  if (first) return { ...first.location, ...excerpt(first.message.text, terms) };
}
