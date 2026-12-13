import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import type { Attachment, ImageAsset, Message } from "./model.js";

const candidates = new WeakMap<Attachment, string>();
export type ImageSource = string | { path: string; recover: () => Promise<string | undefined> };
const sources = new WeakMap<Attachment, ImageSource>();
const dataUrl = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,([a-zA-Z0-9+/=\r\n]+)$/i;
const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif"]);
const maxImageBytes = 24 * 1024 * 1024;
const markdownExtensions = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };

export const imageExtensionsByMime: Record<ImageAsset["mime"], string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif",
};

export function noteImage(attachment: Attachment, reference: string): Attachment {
  if (reference) candidates.set(attachment, reference);
  return attachment;
}

export function imageSource(attachment: Attachment): ImageSource | undefined {
  return sources.get(attachment);
}

export function withImageBackup(attachment: Attachment, path: string, recover: () => Promise<string | undefined>, identity?: string): void {
  if (identity) attachment.imageId = createHash("sha256").update(identity).digest("hex").slice(0, 32);
  sources.set(attachment, { path, recover });
}

export function localImagePath(reference: string, project: string): string | undefined {
  if (/^data:image\//i.test(reference)) return reference;
  if (reference.startsWith("file:")) {
    try { return fileURLToPath(reference); } catch { return undefined; }
  }
  const path = reference.startsWith("sandbox:") ? reference.slice("sandbox:".length) : reference;
  if (path.startsWith("//") || /^[a-z][\w+.-]*:/i.test(path)) return undefined;
  let decoded: string;
  try { decoded = decodeURIComponent(path); } catch { decoded = path; }
  if (isAbsolute(decoded)) return decoded;
  if (decoded && isAbsolute(project)) return resolve(project, decoded);
  return undefined;
}

function namedImage(attachment: Attachment, source: string): Attachment {
  const imageId = createHash("sha256").update(source).digest("hex").slice(0, 32);
  const item = { ...attachment, imageId };
  sources.set(item, source);
  return item;
}

type MarkdownNode = {
  type: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  url?: string;
  identifier?: string;
  alt?: string | null;
};

function walk(node: MarkdownNode, visit: (node: MarkdownNode) => void): void {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}

export function prepareImages(message: Message, project: string): void {
  message.attachments = message.attachments.map((attachment) => {
    const reference = candidates.get(attachment);
    const source = reference && localImagePath(reference, project);
    return source ? namedImage(attachment, source) : attachment;
  });
  if (!message.text.includes("![")) return;
  const tree: MarkdownNode = fromMarkdown(message.text, markdownExtensions);
  const references = new Map<string, string>();
  walk(tree, (node) => {
    if (node.type === "definition" && node.identifier && node.url) references.set(node.identifier, node.url);
  });
  const changes: { start: number; end: number; text: string }[] = [];
  walk(tree, (node) => {
    const reference = node.type === "image" ? node.url : node.type === "imageReference" && node.identifier
      ? references.get(node.identifier)
      : undefined;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (!reference || start === undefined || end === undefined) return;
    const source = localImagePath(reference, project);
    if (!source || !(source.startsWith("data:") || imageExtensions.has(extname(source).toLowerCase()))) return;
    const name = node.alt || (source.startsWith("data:") ? "内嵌图片" : basename(source));
    const attachment = namedImage({ name, type: "image", inline: true }, source);
    if (!message.attachments.some((item) => item.imageId === attachment.imageId && item.inline)) message.attachments.push(attachment);
    const alt = (node.alt ?? "").replace(/[\[\]\\]/g, "\\$&");
    changes.push({ start, end, text: "![" + alt + "](cross-session-image:" + attachment.imageId + ")" });
  });
  if (!changes.length) return;
  let offset = 0;
  const text: string[] = [];
  for (const change of changes) {
    text.push(message.text.slice(offset, change.start), change.text);
    offset = change.end;
  }
  text.push(message.text.slice(offset));
  message.text = text.join("");
  const inline = new Set(message.attachments.filter((item) => item.inline).map((item) => item.imageId));
  message.attachments = message.attachments.filter((item) => item.inline || !item.imageId || !inline.has(item.imageId));
}

function detectMime(data: Buffer): ImageAsset["mime"] | undefined {
  if (data.length < 12) return undefined;
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  const header = data.toString("ascii", 0, 6);
  if (header === "GIF87a" || header === "GIF89a") return "image/gif";
  if (data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (data.toString("ascii", 4, 8) === "ftyp" && /^avi[fs]$/.test(data.toString("ascii", 8, 12))) return "image/avif";
  return undefined;
}

function decodeDataUrl(source: string): Buffer | undefined {
  const base64 = dataUrl.exec(source)?.[1];
  if (base64 && base64.length <= Math.ceil(maxImageBytes / 3) * 4) return Buffer.from(base64, "base64");
  return undefined;
}

export async function readImage(source: ImageSource): Promise<{ mime: ImageAsset["mime"]; bytes: Buffer } | undefined> {
  if (typeof source !== "string") {
    const local = await readImage(source.path);
    if (local) return local;
    const backup = await source.recover();
    return backup?.startsWith("data:image/") ? readImage(backup) : undefined;
  }
  let bytes: Buffer | undefined;
  if (source.startsWith("data:")) {
    bytes = decodeDataUrl(source);
  } else {
    try {
      const file = await stat(source);
      const mayContainDataUrl = extname(source).toLowerCase() === ".txt";
      const limit = mayContainDataUrl ? Math.ceil(maxImageBytes / 3) * 4 + 64 : maxImageBytes;
      if (!file.isFile() || file.size > limit) return undefined;
      bytes = await readFile(source);
      if (mayContainDataUrl && bytes.subarray(0, 11).toString("ascii").toLowerCase() === "data:image/") {
        bytes = decodeDataUrl(bytes.toString("utf8").trimEnd());
      }
    } catch {
      return undefined;
    }
  }
  if (!bytes || bytes.length > maxImageBytes) return undefined;
  const mime = detectMime(bytes);
  return mime ? { mime, bytes } : undefined;
}

export function decodeAsset(asset: ImageAsset): Buffer | undefined {
  const bytes = Buffer.from(asset.data, "base64");
  return bytes.length <= maxImageBytes && detectMime(bytes) === asset.mime ? bytes : undefined;
}
