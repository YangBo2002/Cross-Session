import { z } from "zod";

import { harnesses } from "./harness.js";
import type { Harness } from "./harness.js";
export { harnesses, harnessNames } from "./harness.js";
export type { Harness } from "./harness.js";

export const toolSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  input: z.string().optional(),
  output: z.string().optional(),
  failed: z.boolean().optional(),
});

const imageIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
const imageSchema = z.strictObject({
  mime: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]),
  data: z.string().min(1),
});
const attachmentSchema = z.strictObject({
  name: z.string(),
  type: z.string(),
  imageId: imageIdSchema.optional(),
  inline: z.literal(true).optional(),
});
export type Attachment = z.infer<typeof attachmentSchema>;
export type ImageAsset = z.infer<typeof imageSchema>;

const baseMessageSchema = z.strictObject({
  id: z.string().min(1),
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  at: z.number().finite().optional(),
  attachments: z.array(attachmentSchema),
  tools: z.array(toolSchema),
});
export type Subagent = { id: string; title: string; messages: Message[] };
export type Message = z.infer<typeof baseMessageSchema> & { subagents?: Subagent[] };
export const messageSchema: z.ZodType<Message> = baseMessageSchema.extend({
  // Accept shares created by older senders without exposing this field in parsed messages.
  gapBefore: z.literal(true).optional(),
  subagents: z.array(z.strictObject({
    id: z.string().min(1), title: z.string().min(1), messages: z.array(z.lazy(() => messageSchema)),
  })).optional(),
}).transform(({ gapBefore: _gapBefore, ...message }) => message);
export type ToolRecord = z.infer<typeof toolSchema>;
export type MessageLink = { turnId?: string; queryId?: string };

export function* messageTree(messages: Message[]): Generator<Message> {
  for (const message of messages) {
    yield message;
    for (const child of message.subagents ?? []) yield* messageTree(child.messages);
  }
}

export type Session = {
  id: string;
  harness: Harness;
  title: string;
  project: string;
  updatedAt: number;
  messages: Message[];
  messageLinks?: Record<string, MessageLink>;
};
export type MessageLocation = { messageId: string; branch: string[] };
export type MessageHit = MessageLocation & { before: string; match: string; after: string };
export type SessionSummary = Omit<Session, "messages" | "messageLinks"> & { messageCount: number; hit?: MessageHit };
export type SourceRoot = { harness: Harness; path: string };
export type SourceIssue = SourceRoot & { detail: string };
export type DiscoverResponse = {
  sessions: SessionSummary[];
  totals: Record<Harness, number>;
  projects: string[];
  roots: SourceRoot[];
  issues: SourceIssue[];
  scannedAt: number;
};

export const shareSchema = z.strictObject({
  version: z.literal(1),
  title: z.string().trim().min(1).max(160),
  note: z.string().trim().min(1).max(2000).optional(),
  sessions: z.array(z.strictObject({
    harness: z.enum(harnesses),
    title: z.string().min(1).max(160),
    messages: z.array(messageSchema).min(1),
  })).min(1),
  images: z.record(imageIdSchema, imageSchema).optional(),
});
export type Share = z.infer<typeof shareSchema>;
