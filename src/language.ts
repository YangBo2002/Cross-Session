export const packageLanguage = "zh";
export type Language = "zh" | "en";

export function isLanguage(value: unknown): value is Language {
  return value === "zh" || value === "en";
}

export function resolveLanguage(option?: string): Language {
  const value = option ?? process.env.CROSS_SESSION_LANG ?? packageLanguage;
  if (isLanguage(value)) return value;
  throw new Error("请选择 zh 或 en。 Use zh or en for --lang or CROSS_SESSION_LANG.");
}

// Only translate application diagnostics. Session contents and share snapshots stay untouched.
const errors = new Map<string, string>([
  ["端口必须是 0 到 65535 的整数", "Port must be an integer from 0 to 65535."],
  ["无法获取服务端口", "Could not determine the server port."],
  ["来源格式为 --source <harness>=<path>", "Specify each source as --source <harness>=<path>."],
  ["监听其他设备可访问的地址时，请用 --public-url 指定收件人可访问的服务地址",
    "Set --public-url to an address recipients can reach when listening on a non-loopback host."],
  ["分享服务地址应为 HTTP(S) 地址，例如 http://127.0.0.1:8787 或 https://example.com/crosssession",
    "Use an HTTP or HTTPS share URL such as http://127.0.0.1:8787 or https://example.com/crosssession."],
  ["请发送 JSON", "Send a JSON request body."],
  ["分享内容超过 32 MiB，请减少勾选的消息", "The share exceeds 32 MiB. Select fewer messages."],
  ["无法读取分享数据", "Could not read the share data."],
  ["分享格式无效，请检查标题和已选消息", "Invalid share format. Check the title and selected messages."],
  ["图片超过分享容量，请减少勾选的消息", "The images exceed the upload limit. Select fewer messages."],
  ["页面不存在", "Page not found."],
  ["请求暂时无法完成", "Could not complete the request. Try again later."],
  ["图片原文件无法读取", "Could not read the original image."],
  ["该会话已不在扫描结果中", "This session is no longer in the scan results."],
  ["请选择来源并填写本地路径", "Choose a source and enter a local path."],
  ["尚未配置分享服务", "No share service is configured."],
  ["无法连接分享服务，请确认服务在线后重试", "Could not reach the share service. Check the connection and try again."],
  ["分享服务拒绝了请求", "The share service rejected the request."],
  ["分享服务没有返回有效链接", "The share service did not return a valid link."],
  ["分享中没有这张图片", "Image not found in this share."],
  ["分享链接不存在", "Share not found."],
  ["分享中没有这个会话", "Session not found in this share."],
  ["路径不存在", "Path not found."],
  ["路径不可读取", "Cannot read this path."],
  ["来源无法读取", "Cannot read this source."],
  ["会话来源配置格式无效", "Invalid session source configuration."],
  ["来源必须是目录或文件", "The source must be a file or directory."],
  ["会话日志中间有损坏的 JSON 记录", "The session log contains an invalid JSON record."],
  ["找不到 Codex 分页历史的 thread_items 表", "Missing thread_items table in Codex history."],
  ["暂不支持该 Codex 分页历史结构", "Unsupported Codex history format."],
  ["找不到 Codex 会话记录", "No Codex session records found."],
  ["找不到 Claude Code 会话记录", "No Claude Code session records found."],
  ["找不到 DSH 会话头", "Missing DSH session header."],
  ["DSH 会话日志中间有损坏的 JSON 记录", "The DSH session log contains an invalid JSON record."],
  ["QwenPaw JSON 记录无法读取", "Could not read a QwenPaw JSON record."],
  ["找不到 QwenPaw conversation_history 表", "Missing QwenPaw conversation_history table."],
  ["找不到 Hermes 会话和消息表", "Missing Hermes session and message tables."],
  ["找不到 ZCode 的 session、message、part 表", "Missing ZCode session, message or part tables."],
]);

export function translateError(message: string, language: Language): string {
  if (language === "zh") return message;
  return errors.get(message) ?? message.replace(/^暂不支持 DSH 日志版本 /, "Unsupported DSH log version ");
}
