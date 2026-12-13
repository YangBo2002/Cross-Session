import { randomUUID } from "node:crypto";
import { mkdir, rename, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { harnessNames, shareSchema } from "./model.js";
import type { Message, Share } from "./model.js";
import { decodeAsset, imageExtensionsByMime } from "./images.js";
import { packageLanguage } from "./language.js";
import type { Language } from "./language.js";

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const shareId = (value: string) => idPattern.test(value);
export type StoredShare = { createdAt: string; share: Share };

export class ShareStore {
  constructor(private readonly dir: string) {}

  async initialize(): Promise<void> { await mkdir(this.dir, { recursive: true }); }

  async create(share: Share): Promise<string> {
    const id = randomUUID();
    const temporary = join(this.dir, "." + id + ".tmp");
    const record: StoredShare = { createdAt: new Date().toISOString(), share };
    try {
      await writeFile(temporary, JSON.stringify(record), { flag: "wx", mode: 0o600 });
      await rename(temporary, join(this.dir, id + ".json"));
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
    return id;
  }

  async get(id: string): Promise<StoredShare | undefined> {
    if (!shareId(id)) return undefined;
    try {
      const raw = JSON.parse(await readFile(join(this.dir, id + ".json"), "utf8")) as StoredShare;
      return { createdAt: raw.createdAt, share: shareSchema.parse(raw.share) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
}

function fenced(value: string): string {
  let longest = 2;
  for (const match of value.matchAll(/~+/g)) longest = Math.max(longest, match[0].length);
  const fence = "~".repeat(longest + 1);
  return fence + "\n" + value + "\n" + fence;
}

const markdownLabels = {
  zh: { user: "用户", assistant: "助手", attachment: "附件", unavailable: "（原图不可用）", failed: "（失败）", input: "输入", output: "结果" },
  en: { user: "User", assistant: "Assistant", attachment: "Attachment", unavailable: " (image unavailable)", failed: " (failed)", input: "Input", output: "Output" },
};

function markdownMessage(message: Message, images: Map<string, string>, language: Language): string {
  const labels = markdownLabels[language];
  const lines = ["## " + labels[message.role]];
  if (message.at !== undefined) {
    const date = new Date(message.at);
    if (Number.isFinite(date.getTime())) lines.push(date.toISOString());
  }
  if (message.text) {
    const text = message.text.replace(/!\[((?:\\.|[^\]\\\n])*)\]\(cross-session-image:([a-f0-9]{32})\)/g, (_match, alt: string, id: string) => {
      const path = images.get(id);
      return path ? "![" + alt + "](../" + path + ")" : alt + labels.unavailable;
    });
    lines.push(text);
  }
  for (const attachment of message.attachments) {
    if (attachment.inline) continue;
    const path = attachment.imageId && images.get(attachment.imageId);
    if (path) lines.push("![" + attachment.name.replace(/[\[\]\\]/g, "\\$&") + "](../" + path + ")");
    else lines.push(labels.attachment + " " + attachment.name + (attachment.imageId ? labels.unavailable : " (" + attachment.type + ")"));
  }
  for (const tool of message.tools) {
    lines.push("### " + tool.name.replace(/\s+/g, " ") + (tool.failed ? labels.failed : ""));
    if (tool.input !== undefined) lines.push(labels.input, fenced(tool.input));
    if (tool.output !== undefined) lines.push(labels.output, fenced(tool.output));
  }
  for (const child of message.subagents ?? []) {
    const body = ["### " + child.title.replace(/\s+/g, " "), ...child.messages.map((entry) => markdownMessage(entry, images, language))];
    lines.push(body.join("\n\n").split("\n").map((line) => "> " + line).join("\n"));
  }
  return lines.join("\n\n");
}

export function download(share: Share, language: Language = packageLanguage): Uint8Array<ArrayBuffer> {
  const entries: Record<string, Uint8Array> = {
    "share.json": strToU8(JSON.stringify(share, null, 2) + "\n"),
  };
  const files = new Map<string, string>();
  for (const [id, asset] of Object.entries(share.images ?? {})) {
    const bytes = decodeAsset(asset);
    if (!bytes) continue;
    const path = "images/" + id + "." + imageExtensionsByMime[asset.mime];
    entries[path] = bytes;
    files.set(id, path);
  }
  for (const [index, session] of share.sessions.entries()) {
    const filename = String(index + 1).padStart(2, "0") + "-" + session.harness + ".md";
    const title = session.title.replace(/\s+/g, " ");
    const note = share.note ? "\n\n" + share.note.split("\n").map((line) => "> " + line).join("\n") : "";
    entries["sessions/" + filename] = strToU8(
      "# " + title + "\n\n" + harnessNames[session.harness] + note + "\n\n" + session.messages.map((message) => markdownMessage(message, files, language)).join("\n\n") + "\n",
    );
  }
  return zipSync(entries, { level: 6 });
}
