import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { harnesses, messageTree, shareSchema } from "./model.js";
import type { Harness, ImageAsset, Message, Share, ToolRecord } from "./model.js";
import { decodeAsset, readImage } from "./images.js";
import { download, shareId, ShareStore } from "./share.js";
import { locationKey } from "./search.js";
import type { SourceIndex } from "./sources/index.js";
import { object } from "./sources/common.js";
import { isLanguage, packageLanguage, translateError } from "./language.js";
import type { Language } from "./language.js";

const webDir = fileURLToPath(new URL("../web/", import.meta.url));
const maxBody = 32 * 1024 * 1024;
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2",
};

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function json(response: ServerResponse, status: number, data: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(data));
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  if (request.headers["content-type"]?.split(";", 1)[0].trim() !== "application/json") {
    throw new HttpError(415, "请发送 JSON");
  }
  if (Number(request.headers["content-length"]) > maxBody) throw new HttpError(413, "分享内容超过 32 MiB，请减少勾选的消息");
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += buffer.length;
    if (size > maxBody) {
      request.resume();
      throw new HttpError(413, "分享内容超过 32 MiB，请减少勾选的消息");
    }
    parts.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "无法读取分享数据");
  }
}

async function readShare(request: IncomingMessage): Promise<Share> {
  const result = shareSchema.safeParse(await readBody(request));
  if (!result.success) throw new HttpError(400, "分享格式无效，请检查标题和已选消息");
  return result.data;
}

function sendImage(response: ServerResponse, mime: ImageAsset["mime"], bytes: Buffer): void {
  response.writeHead(200, {
    "Content-Type": mime, "Content-Length": bytes.byteLength,
    "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff",
  });
  response.end(bytes);
}

async function attachImages(share: Share, index: SourceIndex): Promise<string> {
  const ids = new Set<string>();
  const images: Record<string, ImageAsset> = {};
  let bytes = 0;
  for (const session of share.sessions) for (const message of messageTree(session.messages)) for (const attachment of message.attachments) {
    if (attachment.imageId) ids.add(attachment.imageId);
  }
  for (const id of ids) {
    const source = index.image(id);
    const asset = source && await readImage(source);
    if (!asset) continue;
    const data = asset.bytes.toString("base64");
    bytes += data.length;
    if (bytes > maxBody) throw new HttpError(413, "图片超过分享容量，请减少勾选的消息");
    images[id] = { mime: asset.mime, data };
  }
  const serialized = JSON.stringify({ ...share, images: Object.keys(images).length ? images : undefined });
  if (Buffer.byteLength(serialized) > maxBody) throw new HttpError(413, "分享内容超过 32 MiB，请减少勾选的消息");
  return serialized;
}

async function asset(response: ServerResponse, path: string, language: Language, basePath = ""): Promise<boolean> {
  const name = /^\/assets\/[a-zA-Z0-9_.-]+$/.test(path) ? path.slice(1) : path === "/" ? "index.html" : "";
  if (!name || !mime[extname(name)]) return false;
  let bytes: Buffer;
  try {
    bytes = await readFile(join(webDir, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && name !== "index.html") return false;
    throw error;
  }
  response.writeHead(200, {
    "Content-Type": mime[extname(name)],
    "Cache-Control": name === "index.html" ? "no-cache" : "public, max-age=31536000, immutable",
  });
  response.end(name !== "index.html" ? bytes : bytes.toString("utf8")
    .replaceAll('="./assets/', '="' + basePath + '/assets/')
    .replace('<html lang="zh-CN">', language === "en" ? '<html lang="en">' : '<html lang="zh-CN">')
    .replace('data-base-path=""', `data-base-path="${basePath}" data-language="${language}"`));
  return true;
}

type Route = (request: IncomingMessage, response: ServerResponse, url: URL, language: Language) => Promise<boolean>;

function appServer(defaultLanguage: Language, route: Route): Server {
  return createServer((request, response) => {
    void (async () => {
      let language = defaultLanguage;
      try {
        const url = new URL(request.url ?? "/", "http://cross-session.invalid");
        const lang = url.searchParams.get("lang");
        if (isLanguage(lang)) language = lang;
        if (!await route(request, response, url, language)) throw new HttpError(404, "页面不存在");
      } catch (error) {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        if (error instanceof HttpError) json(response, error.status, { error: translateError(error.message, language) });
        else {
          console.error("Cross-Session server error:", error instanceof Error ? error.message : String(error));
          json(response, 500, { error: translateError("请求暂时无法完成", language) });
        }
      }
    })();
  });
}

function basePath(url: URL): string { return url.pathname.replace(/\/$/, ""); }

export function validateBaseUrl(value: string): string {
  try {
    const parsed = new URL(value);
    const path = basePath(parsed);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password ||
      !/^(?:\/[a-zA-Z0-9._~-]+)*$/.test(path) || parsed.search || parsed.hash) throw new Error();
    return parsed.origin + path;
  } catch {
    throw new Error("分享服务地址应为 HTTP(S) 地址，例如 http://127.0.0.1:8787 或 https://example.com/crosssession");
  }
}

export function createLocalServer(index: SourceIndex, shareUrl?: string, defaultLanguage: Language = packageLanguage): Server {
  return appServer(defaultLanguage, async (request, response, url, language) => {
    const route = url.pathname;
    function sendIndex(filters?: URLSearchParams) {
      const result = index.find(filters);
      const issues = result.issues.map((issue) => ({ ...issue, detail: translateError(issue.detail, language) }));
      json(response, 200, { ...result, issues, canPublish: Boolean(shareUrl) });
    }
    if (request.method === "GET" && route === "/api/sessions") {
      await index.refreshIfNeeded();
      sendIndex(url.searchParams);
      return true;
    }
    const image = /^\/api\/images\/([a-f0-9]{32})$/.exec(route);
    if (request.method === "GET" && image) {
      const source = index.image(image[1]);
      const result = source && await readImage(source);
      if (!result) throw new HttpError(404, "图片原文件无法读取");
      sendImage(response, result.mime, result.bytes);
      return true;
    }
    if (request.method === "GET" && route.startsWith("/api/sessions/")) {
      const session = index.session(route.slice("/api/sessions/".length));
      if (!session) throw new HttpError(404, "该会话已不在扫描结果中");
      json(response, 200, session);
      return true;
    }
    if (request.method === "POST" && route === "/api/rescan") {
      await readBody(request);
      await index.refresh();
      sendIndex();
      return true;
    }
    if (request.method === "POST" && route === "/api/sources") {
      const body = object(await readBody(request));
      if (!harnesses.includes(body.harness as Harness) || typeof body.path !== "string" || !body.path.trim()) {
        throw new HttpError(400, "请选择来源并填写本地路径");
      }
      try {
        await index.add({ harness: body.harness as Harness, path: body.path });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") throw new HttpError(400, "路径不存在");
        if (code === "EPERM" || code === "EACCES") throw new HttpError(400, "路径不可读取");
        throw error;
      }
      sendIndex();
      return true;
    }
    if (request.method === "POST" && route === "/api/publish") {
      if (!shareUrl) throw new HttpError(503, "尚未配置分享服务");
      const share = await readShare(request);
      const body = await attachImages(share, index);
      let result: Response;
      try {
        result = await fetch(shareUrl + "/api/shares", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body, signal: AbortSignal.timeout(30000), redirect: "error",
        });
      } catch {
        throw new HttpError(502, "无法连接分享服务，请确认服务在线后重试");
      }
      const receipt = object(await result.json().catch(() => null));
      if (!result.ok) throw new HttpError(result.status, typeof receipt.error === "string" ? receipt.error : "分享服务拒绝了请求");
      try {
        if (typeof receipt.id !== "string" || !shareId(receipt.id) || typeof receipt.url !== "string") throw new Error();
        const link = new URL(receipt.url);
        if (!["http:", "https:"].includes(link.protocol) || link.pathname !== basePath(new URL(shareUrl)) + "/s/" + receipt.id ||
          link.username || link.password || link.search || link.hash) throw new Error();
      } catch {
        throw new HttpError(502, "分享服务没有返回有效链接");
      }
      json(response, 201, { id: receipt.id, url: receipt.url });
      return true;
    }
    // The browser needs the server default to propagate a tab's language override to API calls.
    return request.method === "GET" && asset(response, route, defaultLanguage);
  });
}

function readerMessages(messages: Message[]): Message[] {
  return messages.map((message) => ({
    ...message,
    tools: message.tools.map(({ id, name, failed }) => ({ id, name, failed })),
    subagents: message.subagents?.map((child) => ({ ...child, messages: readerMessages(child.messages) })),
  }));
}

function collectToolDetails(messages: Message[], tools: Record<string, ToolRecord[]>, branch: string[] = []): void {
  for (const message of messages) {
    if (message.tools.length) tools[locationKey({ branch, messageId: message.id })] = message.tools;
    for (const child of message.subagents ?? []) collectToolDetails(child.messages, tools, [...branch, child.id]);
  }
}

export function createShareServer(store: ShareStore, publicUrl: () => string, defaultLanguage: Language = packageLanguage): Server {
  return appServer(defaultLanguage, async (request, response, url, language) => {
    const publicBase = new URL(publicUrl());
    const mount = basePath(publicBase);
    if (mount && url.pathname === mount && request.method === "GET") {
      response.writeHead(308, { Location: mount + "/" + url.search });
      response.end();
      return true;
    }
    if (mount && !url.pathname.startsWith(mount + "/")) return false;
    const route = url.pathname.slice(mount.length);
    if (request.method === "POST" && route === "/api/shares") {
      const share = await readShare(request);
      const id = await store.create(share);
      json(response, 201, { id, url: publicBase.origin + mount + "/s/" + id });
      return true;
    }
    if (request.method !== "GET") return false;
    const api = /^\/api\/shares\/([a-zA-Z0-9-]+)(?:\/tools\/(\d+))?$/.exec(route);
    const image = /^\/s\/([a-zA-Z0-9-]+)\/images\/([a-f0-9]{32})$/.exec(route);
    if (image) {
      const record = await store.get(image[1]);
      const picture = record?.share.images?.[image[2]];
      const bytes = picture && decodeAsset(picture);
      if (!picture || !bytes) throw new HttpError(404, "分享中没有这张图片");
      sendImage(response, picture.mime, bytes);
      return true;
    }
    const view = /^\/s\/([a-zA-Z0-9-]+)(\/download)?$/.exec(route);
    if (api) {
      const record = await store.get(api[1]);
      if (!record) throw new HttpError(404, "分享链接不存在");
      if (api[2] !== undefined) {
        const session = record.share.sessions[Number(api[2])];
        if (!session) throw new HttpError(404, "分享中没有这个会话");
        const tools: Record<string, ToolRecord[]> = {};
        collectToolDetails(session.messages, tools);
        json(response, 200, { tools });
        return true;
      }
      const { images: _images, ...share } = record.share;
      const sessions = url.searchParams.get("view") === "reader"
        ? share.sessions.map((session) => ({ ...session, messages: readerMessages(session.messages) }))
        : share.sessions;
      json(response, 200, { ...record, share: { ...share, sessions } });
      return true;
    }
    if (view?.[2]) {
      const record = await store.get(view[1]);
      if (!record) throw new HttpError(404, "分享链接不存在");
      const archive = download(record.share, language);
      response.writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Length": archive.byteLength,
        "Content-Disposition": 'attachment; filename="cross-session-' + view[1] + '.zip"',
      });
      response.end(archive);
      return true;
    }
    if (view) return asset(response, "/", defaultLanguage, mount);
    if (route === "/") {
      response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      response.end(language === "en" ? "Cross-Session share service" : "Cross-Session 分享服务");
      return true;
    }
    return asset(response, route, defaultLanguage);
  });
}
