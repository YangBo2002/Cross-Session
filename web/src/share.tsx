import { getLanguage, plural, t, useLanguage } from "./i18n.js";
import { memo, useEffect, useMemo, useState } from "react";
import { Check, Copy, Download, ExternalLink, Link2, LoaderCircle, TriangleAlert } from "lucide-react";
import type { Message, Share, ToolRecord } from "../../src/model.js";
import { api, basePath, errorText, post } from "./api.js";
import { hasBody } from "./selection.js";
import { Badge, Brand, LanguageSwitch, Panel } from "./ui.js";
import { loadTranscript, Transcript } from "./transcript.js";

type Receipt = { id: string; url: string };

// An unselected parent can be present solely as a container for a shared branch.
function messageCount(messages: Message[]): number {
  let count = 0;
  for (const message of messages) {
    if (hasBody(message) || message.tools.length || !message.subagents?.length) count++;
    for (const branch of message.subagents ?? []) count += messageCount(branch.messages);
  }
  return count;
}

function formatMessages(count: number, compact = false): string {
  return t(count + (compact ? " 条" : " 条消息"), plural(count, "message"));
}

const ShareContents = memo(function ShareContents({ share, imageBase, shareApi }: { share: Share; imageBase?: string; shareApi?: string }) {
  useLanguage();
  const [current, setCurrent] = useState(0);
  const session = share.sessions[current] ?? share.sessions[0];
  const loadTools = useMemo(() => {
    if (!shareApi) return undefined;
    let request: Promise<Record<string, ToolRecord[]>> | undefined;
    return async (key: string) => {
      request ??= api<{ tools: Record<string, ToolRecord[]> }>(shareApi + "/tools/" + current)
        .then((result) => result.tools)
        .catch((error) => { request = undefined; throw error; });
      return (await request)[key] ?? [];
    };
  }, [shareApi, current]);
  return <div className="share-contents">
    {share.sessions.length > 1 && <nav className="share-tabs" aria-label={t("分享中的会话", "Shared sessions")}>
      {share.sessions.map((entry, index) =>
        <h2 key={index}>
          <button type="button" className={current === index ? "active" : ""} aria-pressed={current === index}
            title={entry.title} onClick={(event) => {
              setCurrent(index);
              event.currentTarget.scrollIntoView({ inline: "nearest", block: "nearest" });
            }}><Badge harness={entry.harness} /><span>{entry.title}</span><small>{formatMessages(messageCount(entry.messages), true)}</small></button>
        </h2>)}
    </nav>}
    <Transcript key={current} items={session.messages} imageBase={imageBase} loadTools={loadTools} />
  </div>;
});

async function copyLink(url: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(url);
    return true;
  } catch {
    return false;
  }
}

export function PublishPanel({ share, note, onNote, title, onTitle, count, canPublish, onClose }: {
  share: Share; note: string; onNote: (text: string) => void; title: string; onTitle: (text?: string) => void;
  count: number; canPublish: boolean; onClose: () => void;
}) {
  useLanguage();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const [receipt, setReceipt] = useState<Receipt>();
  const [copied, setCopied] = useState(false);
  async function publish() {
    if (saving || !canPublish || !title.trim()) return;
    setSaving(true);
    setFailure("");
    try {
      const result = await post<Receipt>("/api/publish", { ...share, title: title.trim(), note: note.trim() || undefined });
      const url = new URL(result.url);
      url.searchParams.set("lang", getLanguage());
      setReceipt({ ...result, url: url.href });
      onNote("");
      onTitle();
      setCopied(await copyLink(url.href));
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setSaving(false);
    }
  }
  return <Panel title={receipt ? t("分享链接", "Share link") : t("预览分享", "Share preview")} className={receipt ? "receipt-dialog" : "publish-dialog"} onClose={onClose}>
    {receipt ? <div className="receipt">
      <span className="success-icon"><Check /></span>
      <p role="status">{copied ? t("链接已复制，可以发给对方了", "Link copied. It’s ready to share.") : t("链接已生成，可手动复制", "Link created. Copy it below.")}</p>
      <input aria-label={t("分享链接", "Share link")} readOnly value={receipt.url} onFocus={(event) => event.currentTarget.select()} />
      <div className="receipt-actions">
        <button className="button primary" type="button" onClick={async () => setCopied(await copyLink(receipt.url))}><Copy />{t("复制链接", "Copy link")}</button>
        <a className="button" href={receipt.url} target="_blank" rel="noreferrer">{t("打开分享页", "Open share")}<ExternalLink /></a>
      </div>
    </div> : <>
      <div className="preview-scroll">
        <form id="publish" className="publish-bar" onSubmit={(event) => { event.preventDefault(); void publish(); }}>
          <label><span>{t("分享标题", "Title")}</span><input value={title} disabled={saving} maxLength={160} required onChange={(event) => onTitle(event.target.value)} /></label>
          <label><span>{t("分享说明（可选）", "Note (optional)")}</span><textarea rows={2} maxLength={2000} value={note} disabled={saving}
            placeholder={t("给对方留一句话", "Add a note for the reader")} onChange={(event) => onNote(event.target.value)} /></label>
        </form>
        <div className="preview-body"><ShareContents share={share} /></div>
      </div>
      <footer className="publish-footer">
        {!canPublish && <p>{t("当前仅限本地查看。使用 ", "Local-only mode. Use ")}<code>--share-url</code>{t(" 指定服务后即可上传。", " to enable uploads.")}</p>}
        {failure && <p className="danger" role="alert"><TriangleAlert />{failure}</p>}
        <span>{share.sessions.length === 1 ? <Badge harness={share.sessions[0].harness} /> : t(share.sessions.length + " 个会话", plural(share.sessions.length, "session"))} · {formatMessages(count)}</span>
        <button className="button primary" type="submit" form="publish" disabled={!canPublish || !title.trim() || saving}>
          {saving ? <LoaderCircle className="spin" /> : <Link2 />}{saving ? t("正在上传…", "Uploading…") : t("上传并复制链接", "Upload & copy link")}
        </button>
      </footer>
    </>}
  </Panel>;
}

export function Reader({ id }: { id: string }) {
  const language = useLanguage();
  const [share, setShare] = useState<Share>();
  const [error, setError] = useState("");
  const sharePath = basePath + "/s/" + encodeURIComponent(id);
  const shareApi = "/api/shares/" + encodeURIComponent(id);
  useEffect(() => {
    const controller = new AbortController();
    void loadTranscript().catch(() => {});
    void api<{ share: Share }>(shareApi + "?view=reader", { signal: controller.signal })
      .then((result) => { document.title = result.share.title + " · Cross-Session"; setShare(result.share); })
      .catch((failure) => { if (!controller.signal.aborted) setError(errorText(failure)); });
    return () => controller.abort();
  }, [shareApi]);
  const count = share?.sessions.reduce((total, session) => total + messageCount(session.messages), 0);
  return <div className="reader">
    <header className="topbar"><Brand /><LanguageSwitch />{share && <a className="button" href={sharePath + "/download?lang=" + language}><Download />{t("下载 ZIP", "Download ZIP")}</a>}</header>
    {share ? <main className="reader-main">
      <header className="reader-heading"><h1>{share.title}</h1><p>
        {share.sessions.length === 1 && <Badge harness={share.sessions[0].harness} />}
        {t(share.sessions.length + " 个会话", plural(share.sessions.length, "session"))} · {formatMessages(count ?? 0)}
      </p></header>
      {share.note && <p className="reader-note">{share.note}</p>}
      <ShareContents share={share} imageBase={sharePath + "/images/"} shareApi={shareApi} />
    </main> : <div className="reader-state" role={error ? "alert" : "status"}>
      {error ? <><TriangleAlert />{error}<button className="button" onClick={() => window.location.reload()}>{t("重新加载", "Reload")}</button></> :
        <><LoaderCircle className="spin" />{t("正在打开分享…", "Loading share…")}</>}
    </div>}
  </div>;
}
