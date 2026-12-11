import { once } from "node:events";
import type { Server } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { harnesses } from "./model.js";
import type { Harness, SourceRoot } from "./model.js";
import { createLocalServer, createShareServer, validateBaseUrl } from "./server.js";
import { ShareStore } from "./share.js";
import { SourceIndex } from "./sources/index.js";

const defaultShareUrl = "https://bloombook.cn/crosssession";

function port(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!value.trim() || !Number.isInteger(number) || number < 0 || number > 65535) throw new Error("端口必须是 0 到 65535 的整数");
  return number;
}

async function listen(server: Server, address: string, number: number): Promise<number> {
  server.listen(number, address);
  await once(server, "listening");
  const bound = server.address();
  if (!bound || typeof bound === "string") throw new Error("无法获取服务端口");
  return bound.port;
}

function source(raw: string): SourceRoot {
  const separator = raw.indexOf("=");
  const harness = raw.slice(0, separator) as Harness;
  const path = raw.slice(separator + 1);
  if (separator < 1 || !harnesses.includes(harness) || !path.trim()) {
    throw new Error("来源格式为 --source <harness>=<path>");
  }
  return { harness, path };
}

function browser(url: string): void {
  const [command, args] = process.platform === "darwin" ? ["open", [url]] :
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] :
    ["xdg-open", [url]];
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", () => console.log("请在浏览器打开 " + url));
  child.unref();
}

export async function run(args: string[]): Promise<void> {
  const serving = args[0] === "serve";
  if (serving) {
    const { values } = parseArgs({ args: args.slice(1), options: {
      host: { type: "string" }, port: { type: "string" },
      "data-dir": { type: "string" }, "public-url": { type: "string" },
      help: { type: "boolean", short: "h" },
    }});
    if (values.help) {
      console.log("用法 cross-session serve [--host 127.0.0.1] [--port 8787] [--data-dir DIR] [--public-url URL]");
      return;
    }
    const host = values.host || "127.0.0.1";
    const configuredUrl = values["public-url"] || process.env.CROSS_SESSION_PUBLIC_URL;
    let publicUrl = configuredUrl ? validateBaseUrl(configuredUrl) : "";
    if (!publicUrl && !["127.0.0.1", "localhost", "::1"].includes(host)) {
      throw new Error("监听其他设备可访问的地址时，请用 --public-url 指定收件人可访问的服务地址");
    }
    const dataDir = resolve(values["data-dir"] || process.env.CROSS_SESSION_DATA_DIR || ".cross-session-shares");
    const store = new ShareStore(dataDir);
    await store.initialize();
    const server = createShareServer(store, () => publicUrl);
    const bound = await listen(server, host, port(values.port, 8787));
    publicUrl ||= "http://" + (host === "::1" ? "[::1]" : host) + ":" + bound;
    console.log("Cross-Session 分享服务 " + publicUrl);
    return;
  }

  const { values } = parseArgs({ args, options: {
    "share-url": { type: "string" }, source: { type: "string", multiple: true },
    port: { type: "string" }, "no-open": { type: "boolean" }, "config": { type: "string" }, "local-only": { type: "boolean" },
    "no-default-sources": { type: "boolean" }, help: { type: "boolean", short: "h" },
  }});
  if (values.help) {
    console.log("用法 cross-session [--share-url URL] [--local-only] [--source <harness>=<path>] [--port PORT] [--no-open]\n" +
      "     cross-session serve --help\n" +
      "分享服务优先使用 --share-url，其次使用 CROSS_SESSION_SHARE_URL，默认 " + defaultShareUrl + "\n" +
      "仅查看本机会话时使用 --local-only\n来源 " + harnesses.join(", "));
    return;
  }
  const address = values["local-only"] ? undefined :
    values["share-url"] ?? process.env.CROSS_SESSION_SHARE_URL ?? defaultShareUrl;
  const shareUrl = address ? validateBaseUrl(address) : undefined;
  const configPath = resolve(values.config || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "cross-session", "sources.json"));
  const index = new SourceIndex(configPath, (values.source ?? []).map(source), !values["no-default-sources"]);
  await index.load();
  const service = createLocalServer(index, shareUrl);
  const bound = await listen(service, "127.0.0.1", port(values.port, 0));
  const url = "http://127.0.0.1:" + bound;
  console.log("Cross-Session 本地工作台 " + url);
  if (shareUrl) console.log("Cross-Session 分享中转 " + shareUrl);
  if (!values["no-open"]) browser(url);
  void index.refresh().catch((error) => console.error("扫描失败", error));
}
