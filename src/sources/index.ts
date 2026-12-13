import { mkdir, readFile, readdir, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { harnesses, messageTree } from "../model.js";
import type { DiscoverResponse, Harness, Session, SessionSummary, SourceIssue, SourceRoot } from "../model.js";
import { dshFile, readDsh } from "./dsh.js";
import { readClaude, readCodex } from "./jsonl.js";
import { readHermes, readZcode } from "./sqlite.js";
import { readQwenPaw } from "./qwenpaw.js";
import type { ReadSource } from "./common.js";
import { key, object } from "./common.js";
import { codexHistoryFile, codexRolloutFile, codexRolloutIds, loadCodexDetail, readCodexHistory } from "./codex-history.js";
import { imageSource } from "../images.js";
import type { ImageSource } from "../images.js";
import { codexChildren, placeCodexChildren } from "./codex-relations.js";
import { firstMessageHit, searchTerms, searchText } from "../search.js";
import type { LocatedMessage } from "../search.js";

const readers: Record<Harness, ReadSource> = {
  codex: readCodex, "claude-code": readClaude, hermes: readHermes, zcode: readZcode, dsh: readDsh, qwenpaw: readQwenPaw,
};

const collectorFiles: Record<Harness, (name: string) => boolean> = {
  codex: (name) => codexHistoryFile.test(name) || codexRolloutFile.test(name),
  "claude-code": (name) => name.endsWith(".jsonl"),
  hermes: (name) => name === "state.db",
  zcode: (name) => name === "db.sqlite",
  dsh: (name) => dshFile.test(name),
  qwenpaw: () => false,
};

const skipDirs = new Set([".git", "node_modules", "cache", "caches", "downloads", "attachments", "media", "tool_results"]);

export function localPath(path: string): string {
  const trimmed = path.trim();
  return resolve(trimmed === "~" ? homedir() : trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(2)) : trimmed);
}

function defaults(): SourceRoot[] {
  const home = homedir();
  const codex = process.env.CODEX_HOME || join(home, ".codex");
  const hermes = process.env.HERMES_HOME || join(home, ".hermes");
  return [
    { harness: "codex", path: join(codex, "thread_history_1.sqlite") },
    { harness: "codex", path: join(codex, "sessions") },
    { harness: "codex", path: join(codex, "archived_sessions") },
    { harness: "claude-code", path: join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects") },
    { harness: "hermes", path: join(hermes, "state.db") },
    { harness: "hermes", path: join(hermes, "profiles") },
    { harness: "zcode", path: join(home, ".zcode", "cli", "db", "db.sqlite") },
    { harness: "dsh", path: join(process.env.DSH_HOME || join(home, ".dsh"), "sessions") },
    { harness: "qwenpaw", path: join(home, ".qwenpaw", "workspaces") },
    { harness: "qwenpaw", path: join(home, ".copaw", "workspaces") },
    ...[process.env.QWENPAW_WORKING_DIR, process.env.COPAW_WORKING_DIR]
      .filter((path): path is string => Boolean(path))
      .map((path): SourceRoot => ({ harness: "qwenpaw", path })),
  ];
}

type Found = SourceRoot & { mtimeMs: number };
type Reporter = (harness: Harness, path: string, error: unknown) => void;

async function collect(root: SourceRoot, report: Reporter, explicit: boolean): Promise<Found[]> {
  const found: Found[] = [];
  const { harness } = root;

  async function visit(path: string, isRoot: boolean): Promise<void> {
    try {
      const attributes = await stat(path);
      if (attributes.isFile() && (isRoot || collectorFiles[harness](basename(path)))) {
        found.push({ harness, path: await realpath(path), mtimeMs: attributes.mtimeMs });
        return;
      }
      if (!attributes.isDirectory()) return;
      const entries = await readdir(path, { withFileTypes: true });
      if (harness === "qwenpaw" && entries.some((entry) => ["history.db", "chats.json", "sessions"].includes(entry.name))) {
        found.push({ harness, path: await realpath(path), mtimeMs: attributes.mtimeMs });
      }
      for (const entry of entries) {
        const entryName = entry.name;
        if (entry.isFile() && collectorFiles[harness](entryName)) await visit(join(path, entryName), false);
        if (entry.isDirectory() && !entryName.startsWith(".") && !skipDirs.has(entryName) &&
          !(harness === "qwenpaw" && entryName === "sessions")) await visit(join(path, entryName), false);
      }
    } catch (error) {
      if (!isRoot || explicit || (error as NodeJS.ErrnoException).code !== "ENOENT") report(harness, path, error);
    }
  }

  await visit(localPath(root.path), true);
  return found;
}

function pickDshGenerations(sources: Found[]): Found[] {
  const byDirectory = new Map<string, Found>();
  const version = (file: string) => Number(dshFile.exec(basename(file))?.[1] ?? 0);
  for (const source of sources) {
    if (source.harness !== "dsh") continue;
    const dir = dirname(source.path);
    const old = byDirectory.get(dir);
    if (!old || version(source.path) > version(old.path) ||
      (version(source.path) === version(old.path) && source.path.endsWith(".zstd"))) byDirectory.set(dir, source);
  }
  return sources.filter((source) => source.harness !== "dsh" || byDirectory.get(dirname(source.path)) === source);
}

const rootKey = (source: SourceRoot) => source.harness + "\0" + source.path;

export class SourceIndex {
  private custom: SourceRoot[] = [];
  private data = new Map<string, Session>();
  private codexThreads = codexChildren(this.data);
  private images = new Map<string, ImageSource>();
  private lastOpened?: Session;
  private searchable = new Map<string, { text: string; messages: LocatedMessage[] }>();
  private lastScan = 0;
  private errors: SourceIssue[] = [];
  private scanning?: Promise<void>;
  private changes: Promise<void> = Promise.resolve();

  constructor(
    private readonly configPath?: string,
    private readonly extra: SourceRoot[] = [],
    private readonly includeDefaults = true,
  ) {}

  async load(): Promise<void> {
    if (!this.configPath) return;
    try {
      const config = object(JSON.parse(await readFile(this.configPath, "utf8")));
      if (!Array.isArray(config.sources)) throw new Error("会话来源配置格式无效");
      this.custom = config.sources.map(object).filter((root): root is SourceRoot =>
        harnesses.includes(root.harness as Harness) && typeof root.path === "string" && Boolean(root.path.trim()),
      ).map(({ harness, path }) => ({ harness, path: localPath(path) }));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  add(root: SourceRoot): Promise<void> {
    const pending = this.changes.then(() => this.addRoot(root));
    this.changes = pending.catch(() => {});
    return pending;
  }

  private async addRoot(root: SourceRoot): Promise<void> {
    const entry = { harness: root.harness, path: localPath(root.path) };
    const attributes = await stat(entry.path);
    if (!attributes.isDirectory() && !attributes.isFile()) throw new Error("来源必须是目录或文件");
    if (!this.custom.some((source) => rootKey(source) === rootKey(entry))) {
      const next = [...this.custom, entry];
      if (this.configPath) {
        const temporary = this.configPath + "." + randomUUID() + ".tmp";
        await mkdir(dirname(this.configPath), { recursive: true });
        await writeFile(temporary, JSON.stringify({ sources: next }, null, 2) + "\n", { mode: 0o600 });
        await rename(temporary, this.configPath);
      }
      this.custom = next;
    }
    if (this.scanning) await this.scanning;
    await this.refresh();
  }

  refresh(): Promise<void> {
    this.scanning ??= this.scan().finally(() => { this.scanning = undefined; });
    return this.scanning;
  }

  async refreshIfNeeded(): Promise<void> {
    if (!this.lastScan) await this.refresh();
  }

  session(id: string): Session | undefined {
    if (this.lastOpened?.id === id) return this.lastOpened;
    const summary = this.data.get(id);
    if (!summary) return undefined;
    const session = this.loadSession(summary);
    registerImages(this.images, session);
    this.lastOpened = session;
    return session;
  }

  private loadSession(summary: Session): Session {
    const session = loadCodexDetail(summary);
    const children = this.codexThreads.byParent.get(session.id);
    if (!children?.length) return session;
    return { ...session, messages: placeCodexChildren(session.messages, children, (child) => this.loadSession(child)) };
  }

  image(id: string): ImageSource | undefined { return this.images.get(id); }

  find(params = new URLSearchParams()): DiscoverResponse {
    const terms = searchTerms(params.get("q") ?? "");
    const harness = params.get("harness");
    const project = params.get("project");
    const after = params.get("after");
    const boundary = after ? Date.parse(after) : NaN;
    const totals = Object.fromEntries(harnesses.map((name) => [name, 0])) as Record<Harness, number>;
    const projects = new Set<string>();
    const sessions: SessionSummary[] = [];
    for (const { messages, messageLinks: _links, ...summary } of this.data.values()) {
      if (this.codexThreads.nested.has(summary.id)) continue;
      totals[summary.harness]++;
      if (summary.project) projects.add(summary.project);
      if (harness && summary.harness !== harness || project && summary.project !== project ||
        Number.isFinite(boundary) && summary.updatedAt < boundary) continue;
      const searchable = this.searchable.get(summary.id);
      if (!terms.every((term) => searchable?.text.includes(term))) continue;
      const hit = terms.length && searchable ? firstMessageHit(searchable.messages, terms) : undefined;
      sessions.push({ ...summary, messageCount: messages.filter((message) => message.text.trim() || message.attachments.length).length, ...(hit && { hit }) });
    }
    return {
      sessions: sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)),
      totals, projects: Array.from(projects).sort(), roots: [...this.extra, ...this.custom],
      issues: this.errors, scannedAt: this.lastScan,
    };
  }

  private async scan(): Promise<void> {
    const issues: SourceIssue[] = [];
    const report: Reporter = (harness, path, error) => {
      const code = (error as NodeJS.ErrnoException).code;
      const detail = code === "ENOENT" ? "路径不存在" : code === "EACCES" || code === "EPERM" ? "路径不可读取" :
        error instanceof Error ? error.message : "来源无法读取";
      issues.push({ harness, path, detail });
    };
    const files = new Map<string, Found>();
    const base = this.includeDefaults ? defaults() : [];
    const manual = [...this.extra, ...this.custom];
    for (const root of [...base, ...manual]) {
      for (const source of await collect(root, report, manual.includes(root))) files.set(rootKey(source), source);
    }
    const next = new Map<string, Session>();
    const projected = (file: Found) => file.harness === "codex" && codexHistoryFile.test(basename(file.path));
    const candidates = pickDshGenerations(Array.from(files.values()));
    // Prefer the SQLite transcript, but retain all of its rollout segments as image backups.
    const rollouts = new Map<string, string[]>();
    for (const file of candidates) {
      if (file.harness !== "codex" || !codexRolloutFile.test(basename(file.path))) continue;
      const id = codexRolloutIds(file.path)?.threadId;
      if (!id) continue;
      const segments = rollouts.get(id) ?? [];
      segments.push(file.path);
      rollouts.set(id, segments);
    }
    const projectedIds = new Set<string>();
    for (const file of [...candidates.filter(projected), ...candidates.filter((file) => !projected(file))]) {
      try {
        const filename = basename(file.path);
        if (file.harness === "codex" && codexRolloutFile.test(filename)) {
          const id = codexRolloutIds(filename)?.threadId;
          if (id && projectedIds.has("codex-" + key(id))) continue;
        }
        const onIssue = (path: string, error: unknown) => report(file.harness, path, error);
        const sessions = projected(file)
          ? readCodexHistory(file.path, file.mtimeMs, onIssue, rollouts)
          : await readers[file.harness](file.path, file.mtimeMs, onIssue);
        for (const session of sessions) {
          if (projected(file)) projectedIds.add(session.id);
          else if (projectedIds.has(session.id)) continue;
          const prior = next.get(session.id);
          if (!prior || session.messages.length > prior.messages.length ||
            (session.messages.length === prior.messages.length && session.updatedAt > prior.updatedAt)) next.set(session.id, session);
        }
      } catch (error) {
        report(file.harness, file.path, error);
      }
    }
    const images = new Map<string, ImageSource>();
    for (const session of next.values()) registerImages(images, session);
    this.images = images;
    this.lastOpened = undefined;
    this.data = next;
    this.codexThreads = codexChildren(next);
    const searchEntry = (session: Session, branch: string[] = []): { text: string; messages: LocatedMessage[] } => {
      const children = (this.codexThreads.byParent.get(session.id) ?? []).map((child) => searchEntry(child, [...branch, child.id]));
      return {
        text: searchText([session.title, session.project, ...session.messages.map((message) => message.text), ...children.map((child) => child.text)].join("\n")),
        messages: [...session.messages.map((message) => ({ message, location: { messageId: message.id, branch } })),
          ...children.flatMap((child) => child.messages)],
      };
    };
    this.searchable = new Map(Array.from(next.values())
      .filter(({ id }) => !this.codexThreads.nested.has(id))
      .map((session) => [session.id, searchEntry(session)]));
    this.errors = issues;
    this.lastScan = Date.now();
  }
}

function registerImages(images: Map<string, ImageSource>, session: Session): void {
  for (const message of messageTree(session.messages)) for (const attachment of message.attachments) {
    const source = imageSource(attachment);
    if (!attachment.imageId || !source) continue;
    // Keep the shared backup lookup and its result when reopening a projected session.
    if (typeof images.get(attachment.imageId) !== "object") images.set(attachment.imageId, source);
  }
}
