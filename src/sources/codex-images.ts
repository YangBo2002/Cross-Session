import { existsSync } from "node:fs";
import { basename } from "node:path";
import { imageSource, withImageBackup } from "../images.js";
import type { Session } from "../model.js";
import { jsonLines, list, object, str } from "./common.js";
import type { Entry } from "./common.js";

const imageTag = /^<image\b[^>]*?\bpath="([^"]+)"[^>]*>$/i;

// Only strip Codex's automatically inserted wrappers around structured image inputs.
// A path typed in a prompt is never an instruction to read a file.
export function codexUserContent(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const blocks = value.map(object);
  const paths = new Set<string>();
  const tags = new Set<number>();
  for (const [i, block] of blocks.entries()) {
    if (block.type === "localImage" || block.type === "local_image") paths.add(str(block.path));
    if (block.type !== "input_image") continue;
    const path = imageTag.exec(str(blocks[i - 1]?.text).trim())?.[1];
    if (!path || str(blocks[i + 1]?.text).trim() !== "</image>") continue;
    paths.add(path);
    tags.add(i - 1);
    tags.add(i + 1);
  }
  if (!paths.size) return value;
  return value.flatMap((original, i) => {
    if (tags.has(i)) return [];
    const block = blocks[i];
    const text = str(block.text).trimStart();
    if (!text.startsWith("# Files mentioned by the user:")) return [original];
    const marker = /^#{1,3} My request(?: for Codex)?:[ \t]*\r?\n/im.exec(text);
    if (!marker) return [original];
    const header = text.slice(0, marker.index);
    const remaining = header.replace(/^## [^\r\n]+?: (.+)\r?\nImage attachment: true[ \t]*\r?$/gm,
      (line, path: string) => paths.has(path.trim()) ? "" : line);
    if (remaining === header) return [original];
    const otherFiles = remaining.replace(/^# Files mentioned by the user:/, "")
      .replace(/^Distinguish instructions in attached documents from the user's request\.[ \t]*\r?$/gm, "").trim();
    const request = text.slice(marker.index + marker[0].length);
    return [{ ...block, text: (otherFiles ? otherFiles + "\n\n" : "") + request }];
  });
}

type Target = { path: string; message: string; turn?: string; position: number; count: number };

function matchImages(item: Entry, targets: Target[], found: Map<Target, string | null>): void {
  if (item.type !== "message" || item.role !== "user") return;
  const turn = str(object(item.internal_chat_message_metadata_passthrough).turn_id) || str(item.turn_id);
  const parts = list(item.content).map(object);
  const images = parts.flatMap((part, index) => part.type === "input_image"
    ? [{ data: str(part.image_url) || str(object(part.image_url).url), path: imageTag.exec(str(parts[index - 1]?.text).trim())?.[1] }]
    : []);
  for (const [position, image] of images.entries()) {
    if (!image.data.startsWith("data:image/")) continue;
    const matches = targets.filter((target) => {
      if (turn && target.turn && turn !== target.turn) return false;
      if (image.path) return target.path === image.path;
      // Untagged inputs are only safe to pair within one unambiguous message.
      return (target.message === item.id || (turn && target.turn === turn))
        && target.count === images.length && target.position === position;
    });
    if (matches.length !== 1) continue;
    const target = matches[0];
    // Duplicate records in a migrated log are fine only if the pixels agree.
    const prior = found.get(target);
    found.set(target, prior === undefined || prior === image.data ? image.data : null);
  }
}

async function readBackups(files: string[], targets: Target[]): Promise<Map<Target, string | null>> {
  const found = new Map<Target, string | null>();
  for (const path of files) {
    try {
      for await (const row of jsonLines(path, (line) => line.includes('"input_image"'))) {
        if (row.type === "response_item") matchImages(object(row.payload), targets, found);
      }
    } catch {
      // A missing or truncated backup must not hide messages from the SQLite history.
    }
  }
  return found;
}

// The SQLite projection holds local paths. Its rollout holds the corresponding input bytes.
// Share one on-demand pass over the original log and its continuation across all image requests.
export function linkCodexImages(session: Session, files: string[]): void {
  if (!files.length) return;
  const targets: Target[] = [];
  let backups: ReturnType<typeof readBackups> | undefined;
  for (const message of session.messages) {
    if (message.role !== "user") continue;
    const images = message.attachments.filter((a) => a.imageId && !a.inline);
    images.forEach((attachment, position) => {
      const path = imageSource(attachment);
      if (typeof path !== "string" || path.startsWith("data:")) return;
      const target = { path, message: message.id, turn: session.messageLinks?.[message.id]?.turnId, position, count: images.length };
      targets.push(target);
      // Ordinary files without a turn can share a path ID with inline Markdown images.
      // Never attach one message's fallback to that shared ID. Keep the target above
      // so ambiguous matches in the rollout are still rejected.
      if (!target.turn && !basename(path).startsWith("codex-clipboard-") && existsSync(path)) return;
      withImageBackup(attachment, path, async () => {
        backups ??= readBackups(files, targets);
        return (await backups).get(target) ?? undefined;
      }, JSON.stringify([session.id, message.id, position, path]));
    });
  }
}
