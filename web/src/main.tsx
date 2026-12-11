import { lazy, memo, startTransition, StrictMode, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { harnesses, harnessNames } from "../../src/harness.js";
import type { DiscoverResponse, Harness, Message, MessageLocation, Session, Share, ToolRecord } from "../../src/model.js";
import { locateMessages, locationKey, matchesMessage, searchTerms } from "../../src/search.js";
import { date } from "./date.js";
import { choiceKey, contextIndices, groupChoices, locationOf, messageLabel, positions, queryGroups,
  saveChoices, selectAll, selectQuery, selectSubagents, subagentsSelected, toShare } from "./selection.js";
import type { Choice, QueryGroup, Scope } from "./selection.js";
import type { Jump, LoadTools } from "./message-card.js";
import "./style.css";

type Index = DiscoverResponse & { canPublish: boolean };
type Receipt = { id: string; url: string };
type Focus = Jump & { sessionId: string };
type SelectionSession = Pick<Session, "id" | "title" | "harness">;
type WorkbenchPanel = { kind: "sources" | "selection-overview" }
  | { kind: "selection-detail"; session: SelectionSession; fromOverview?: boolean }
  | { kind: "quick-selection"; session: Session; transcriptSelection: Map<string, Choice> }
  | { kind: "publish"; share: Share; fromOverview: boolean };

const root = document.getElementById("root");
if (!root) throw new Error("缺少应用容器");
const basePath = root.dataset.basePath || "";

function leaf(path: string): string { return path.split(/[/\\]/).filter(Boolean).at(-1) || path; }
function errorText(error: unknown): string { return error instanceof Error ? error.message : "请求失败"; }

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(basePath + path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "请求失败");
  return result as T;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function Badge({ harness }: { harness: Harness }) {
  return <span className={"badge badge-" + harness}>{harnessNames[harness]}</span>;
}

function Brand() {
  return <div className="brand"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span><strong>Cross-Session</strong></div>;
}

const loadTranscript = () => import("./message-card.js");
const MessageTranscript = lazy(loadTranscript);
const localImages = "/api/images/";

const Transcript = memo(function Transcript({ items, session, selected, onSelect, onContext, onTools, onSubagents, jump, loadTools, imageBase = localImages }: {
  items: Message[]; session?: Session; selected?: Map<string, Choice>; imageBase?: string; jump?: Jump;
  loadTools?: LoadTools;
  onSelect?: (session: Session, scope: Scope, index: number, extend: boolean, checked: boolean) => void;
  onContext?: (session: Session, scope: Scope, indices: number[]) => void;
  onTools?: (key: string) => void;
  onSubagents?: (session: Session, scope: Scope, index: number, checked: boolean) => void;
}) {
  return <Suspense fallback={<p role="status">正在加载消息…</p>}>
    <MessageTranscript items={items} imageBase={imageBase} jump={jump} loadTools={loadTools} controls={session && onSelect && ((scope, index) => {
      const key = choiceKey(session.id, locationOf(scope.path, scope.items[index].id));
      const chosen = selected?.get(key);
      const hasSubagents = Boolean(scope.items[index].subagents?.length);
      const context = chosen ? contextIndices(scope, index).filter((neighbor) =>
        !selected?.has(choiceKey(session.id, locationOf(scope.path, scope.items[neighbor].id)))) : [];
      return {
        includeTools: chosen?.includeTools,
        includeSubagents: Boolean(chosen && selected && hasSubagents && subagentsSelected(selected, session.id, scope, index)),
        onSelect: (extend, checked) => onSelect(session, scope, index, extend, checked),
        onTools: onTools && (() => onTools(key)),
        onSubagents: onSubagents && ((checked) => onSubagents(session, scope, index, checked)),
        onContext: onContext && context.length ? () => onContext(session, scope, context) : undefined,
      };
    })} />
  </Suspense>;
});

function ShareContents({ share, imageBase, shareApi }: { share: Share; imageBase?: string; shareApi?: string }) {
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
    {share.sessions.length > 1 && <nav className="share-tabs" aria-label="分享中的会话">
      {share.sessions.map((entry, index) =>
        <button type="button" key={index} className={current === index ? "active" : ""} aria-pressed={current === index}
          onClick={() => setCurrent(index)}><Badge harness={entry.harness} /><span>{entry.title}</span><small>{entry.messages.length} 条</small></button>)}
    </nav>}
    <div className="shared-session">
      <div className="shared-session-heading"><Badge harness={session.harness} /><h2>{session.title}</h2></div>
      <Transcript key={current} items={session.messages} imageBase={imageBase} loadTools={loadTools} />
    </div>
  </div>;
}

function Panel({ title, onClose, children, className }: {
  title: string; onClose: () => void; children: ReactNode; className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  function dismiss() {
    dialog.current?.close();
    onClose();
  }
  return <dialog ref={dialog} className={className ? `panel ${className}` : "panel"} aria-label={title}
    onCancel={(event) => { event.preventDefault(); dismiss(); }}>
    <header className="panel-heading"><h2>{title}</h2>
      <button className="button panel-close" type="button" onClick={dismiss}><span>关闭</span></button></header>
    <div className="panel-body">{children}</div>
  </dialog>;
}

async function copyLink(url: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(url);
    return true;
  } catch {
    return false;
  }
}

function PublishPanel({ share, note, onNote, canPublish, onClose }: {
  share: Share; note: string; onNote: (text: string) => void; canPublish: boolean; onClose: () => void;
}) {
  const [title, setTitle] = useState(share.title);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const [receipt, setReceipt] = useState<Receipt>();
  const [copied, setCopied] = useState(false);
  async function publish() {
    setSaving(true);
    setFailure("");
    try {
      const result = await post<Receipt>("/api/publish", { ...share, title: title.trim(), note: note.trim() || undefined });
      setReceipt(result);
      onNote("");
      setCopied(await copyLink(result.url));
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setSaving(false);
    }
  }
  return <Panel title={receipt ? "分享链接" : "预览分享"} onClose={onClose}>
    {receipt ? <div className="receipt">
      <p role="status">{copied ? "链接已复制。" : "链接已生成，可手动复制。"}</p>
      <input aria-label="分享链接" readOnly value={receipt.url} onFocus={(event) => event.currentTarget.select()} />
      <div className="receipt-actions">
        <button className="button primary" type="button" onClick={async () => setCopied(await copyLink(receipt.url))}>复制链接</button>
        <a className="button" href={receipt.url} target="_blank" rel="noreferrer">打开分享页</a>
      </div>
    </div> : <>
      <form className="publish-bar" onSubmit={(event) => { event.preventDefault(); void publish(); }}>
        <label><span>分享标题</span><input value={title} maxLength={160} required onChange={(event) => setTitle(event.target.value)} /></label>
        <button className="button primary" disabled={!canPublish || !title.trim() || saving}>{saving ? "正在上传…" : "上传并复制链接"}</button>
        <label className="publish-note"><span>分享说明（可选）</span><textarea rows={2} maxLength={2000} value={note}
          onChange={(event) => onNote(event.target.value)} /></label>
      </form>
      {!canPublish && <p className="panel-note">尚未配置分享服务。用 <code>--share-url</code> 指定服务地址后即可上传。</p>}
      {failure && <p className="panel-note danger" role="alert">{failure}</p>}
      <div className="preview-body"><ShareContents share={share} /></div>
    </>}
  </Panel>;
}

function SourcesPanel({ index, onClose, onAdd }: { index?: Index; onClose: () => void; onAdd: () => void }) {
  const [harness, setHarness] = useState<Harness>("codex");
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!path.trim()) return;
    setBusy(true);
    setFailure("");
    try {
      const result = await post<Index>("/api/sources", { harness, path });
      const issue = result.issues.find((item) => item.harness === harness && item.path.endsWith(path.trim().replace(/^~/, "")));
      if (issue) setFailure(issue.detail);
      setPath("");
      onAdd();
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  return <Panel title="本地来源" onClose={onClose}>
    <div className="source-panel">
      <ul className="source-counts">{harnesses.map((name) =>
        <li key={name}><Badge harness={name} /><strong>{index?.totals[name] ?? 0}</strong></li>)}</ul>
      <form className="source-form" onSubmit={submit}>
        <label>来源<select value={harness} onChange={(event) => setHarness(event.target.value as Harness)}>
          {harnesses.map((name) => <option key={name} value={name}>{harnessNames[name]}</option>)}</select></label>
        <label>本地目录或文件<input placeholder="~/path/to/sessions" value={path} onChange={(event) => setPath(event.target.value)} required /></label>
        <button className="button primary" disabled={busy}>{busy ? "正在扫描…" : "添加并扫描"}</button>
      </form>
      {failure && <p role="alert" className="danger">{failure}</p>}
      {!!index?.roots.length && <ul className="source-paths">{index.roots.map((root, index) =>
        <li key={root.harness + root.path + index}><Badge harness={root.harness} /><code>{root.path}</code></li>)}</ul>}
      {!!index?.issues.length && <section className="issues"><h3>读取状态</h3>
        {index.issues.map((issue, index) => <p key={issue.harness + issue.path + index}><strong>{harnessNames[issue.harness]}</strong> {issue.detail}<small>{issue.path}</small></p>)}
      </section>}
    </div>
  </Panel>;
}

function SelectedPanel({ session, choices, onRemove, onLocate, onClear, onBack, onClose }: {
  session: SelectionSession; choices: Choice[]; onRemove: (key: string) => void;
  onLocate: (choice: Choice) => void; onClear: () => void; onBack?: () => void; onClose: () => void;
}) {
  return <Panel title="本会话已选消息" onClose={onClose}>
    <div className="chosen-panel">
      {onBack && <button className="button quiet selection-back" type="button" onClick={onBack}>返回已选会话</button>}
      <div className="selection-panel-toolbar">
        <h3><Badge harness={session.harness} /><span>{session.title}</span></h3>
        {choices.length > 0 && <button className="button quiet" type="button" onClick={onClear}>清空本会话</button>}
      </div>
      {choices.length ? <ul>{choices.map((item) => {
        const key = choiceKey(item.sessionId, locationOf(item.path, item.message.id));
        const branch = item.path.at(-1);
        return <li key={key}>
          <div><small>{branch?.title ?? (item.message.role === "user" ? "用户" : "助手")} {date(item.message.at)}</small>
            <p>{messageLabel(item.message)}</p></div>
          <button className="button quiet" type="button" onClick={() => onLocate(item)}>定位</button>
          <button className="button quiet" type="button" onClick={() => onRemove(key)}>撤选</button>
        </li>;
      })}</ul> : <p className="selection-empty">本会话暂无已选消息</p>}
    </div>
  </Panel>;
}

function SelectionOverview({ groups, total, onOpen, onRemove, onClear, onPublish, onClose }: {
  groups: Choice[][]; total: number; onOpen: (session: SelectionSession) => void; onRemove: (id: string) => void;
  onClear: () => void; onPublish: () => void; onClose: () => void;
}) {
  return <Panel title="已选会话" onClose={onClose}>
    <div className="chosen-panel">
      <div className="selection-panel-toolbar">
        <p aria-live="polite">{groups.length} 个会话 · {total} 条已选消息</p>
        {total > 0 && <div className="selection-actions">
          <button className="button quiet" type="button" onClick={onClear}>清空全部已选</button>
          <button className="button primary" type="button" onClick={onPublish}>预览并分享</button>
        </div>}
      </div>
      {groups.length ? <ul className="selection-session-list">{groups.map((group) => {
        const { sessionId, sessionTitle, harness } = group[0];
        return <li key={sessionId}>
          <div><h3><Badge harness={harness} /><span>{sessionTitle}</span></h3><small>{group.length} 条已选消息</small></div>
          <div className="selection-actions overview-row-actions">
            <button className="button quiet" type="button" onClick={() => onOpen({ id: sessionId, title: sessionTitle, harness })}>查看消息</button>
            <button className="button quiet" type="button" onClick={() => onRemove(sessionId)}>移除会话</button>
          </div>
        </li>;
      })}</ul> : <p className="selection-empty">暂无已选会话</p>}
    </div>
  </Panel>;
}

const queryPageSize = 24;
const replyPageSize = 8;
const promptPreviewLength = 320;
type QuickDetail = "query" | "answers";

function PageControls({ page, count, pageSize, label, onPage }: {
  page: number; count: number; pageSize: number; label: string; onPage: (page: number) => void;
}) {
  const pageCount = Math.ceil(count / pageSize);
  if (pageCount <= 1) return null;
  return <nav className="quick-pagination" aria-label={label + "分页"}>
    <small aria-live="polite">共 {count} 条{label} <span aria-hidden="true">·</span> 第 {page + 1} / {pageCount} 页</small>
    <div className="quick-page-actions">
      <button type="button" className="button" disabled={page === 0} onClick={() => onPage(page - 1)}>上一页</button>
      <button type="button" className="button" disabled={page + 1 >= pageCount} onClick={() => onPage(page + 1)}>下一页</button>
    </div>
  </nav>;
}

function QuickReplies({ answers }: { answers: Message[] }) {
  const [page, setPage] = useState(0);
  const visible = useMemo(() => answers.slice(page * replyPageSize, (page + 1) * replyPageSize), [answers, page]);
  return <>
    <PageControls page={page} count={answers.length} pageSize={replyPageSize} label="回复" onPage={setPage} />
    <Transcript items={visible} />
  </>;
}

function QuickQuery({ query, answers, checked, partial, detail, onDetail, onCheck }: {
  query: Message; answers: Message[]; checked: boolean; partial: boolean; detail?: QuickDetail;
  onDetail: (detail: QuickDetail) => void; onCheck: (value: boolean) => void;
}) {
  const queryItems = useMemo(() => [query], [query]);
  const text = query.text.trimStart();
  const snippet = text.slice(0, promptPreviewLength)
    .replace(/!\[([^\]]*)\]\(cross-session-image:[a-f0-9]{32}\)/g, "$1").trimEnd();
  const hasMore = text.length > promptPreviewLength;
  const hasRichPrompt = hasMore || Boolean(query.attachments.length) || /[\n`*_~\[\]]/.test(snippet);
  return <article className="quick-query">
    <label className="quick-query-select">
      <input type="checkbox" ref={(input) => { if (input) input.indeterminate = partial; }} checked={checked}
        aria-label={"选中提问和回复 " + messageLabel(query)} onChange={(event) => onCheck(event.currentTarget.checked)} />
      选择提问和回复
    </label>
    {detail === "query" ? <Transcript items={queryItems} /> : <div className="quick-query-preview">
      {snippet && <p>{snippet}{hasMore ? "…" : ""}</p>}
      {query.attachments.length > 0 && <small>{query.attachments.length} 个附件</small>}
    </div>}
    {hasRichPrompt && <button type="button" className="context-button quick-full-query" aria-expanded={detail === "query"}
      onClick={() => onDetail("query")}>{detail === "query" ? "收起完整提问" : "查看完整提问"}</button>}
    {answers.length ? <details className="quick-answers" open={detail === "answers"}>
      <summary onClick={(event) => { event.preventDefault(); onDetail("answers"); }}>
        {detail === "answers" ? "收起" : "展开"} {answers.length} 条回复
      </summary>
      {detail === "answers" && <QuickReplies answers={answers} />}
    </details> : <small className="quick-no-answer">暂无回复</small>}
  </article>;
}

type QuickSelectProps = {
  session: Session; selected: Map<string, Choice>; onUpdate: (update: (previous: Map<string, Choice>) => Map<string, Choice>) => void;
};

function QuickSelectPanel({ onClose, ...props }: QuickSelectProps & { onClose: () => void }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let render = 0;
    const paint = requestAnimationFrame(() => {
      render = requestAnimationFrame(() => startTransition(() => setReady(true)));
    });
    return () => { cancelAnimationFrame(paint); cancelAnimationFrame(render); };
  }, []);
  return <Panel title="快速选择" className="quick-select-dialog" onClose={onClose}>
    {ready ? <QuickSelectBody {...props} /> : <p className="panel-note" role="status">正在读取提问…</p>}
  </Panel>;
}

function QuickSelectBody({ session, selected, onUpdate }: QuickSelectProps) {
  const [page, setPage] = useState(0);
  const [detail, setDetail] = useState<{ query: number; kind: QuickDetail }>();
  const top = useRef<HTMLDivElement>(null);
  const scope = useMemo(() => ({ items: session.messages, path: [], positions: positions(session.messages) }), [session]);
  const groups = useMemo(() => queryGroups(session.messages, session.messageLinks), [session]);
  const isSelected = (index: number) => selected.has(choiceKey(session.id, locationOf(scope.path, scope.items[index].id)));
  function toggle(group: QueryGroup, checked: boolean) {
    onUpdate((previous) => selectQuery(previous, session, scope, groups, group, checked));
  }
  function changePage(next: number) {
    setPage(next);
    setDetail(undefined);
    top.current?.scrollIntoView({ block: "start", inline: "nearest" });
  }
  return <div className="quick-panel" ref={top}>
    <PageControls page={page} count={groups.length} pageSize={queryPageSize} label="提问" onPage={changePage} />
    {groups.slice(page * queryPageSize, (page + 1) * queryPageSize).map((group) => {
      const query = scope.items[group.query];
      const chosen = isSelected(group.query);
      const checked = chosen && group.answers.every(isSelected);
      return <QuickQuery key={query.id} query={query} answers={group.answers.map((index) => scope.items[index])}
        checked={checked} partial={chosen && !checked} detail={detail?.query === group.query ? detail.kind : undefined}
        onDetail={(kind) => setDetail((current) => current?.query === group.query && current.kind === kind
          ? undefined : { query: group.query, kind })} onCheck={(value) => toggle(group, value)} />;
    })}
    {!groups.length && <p>此会话没有用户提问</p>}
  </div>;
}

function Workbench() {
  const [index, setIndex] = useState<Index>();
  const [indexedQuery, setIndexedQuery] = useState("");
  const [query, setQuery] = useState("");
  const [harness, setHarness] = useState("");
  const [project, setProject] = useState("");
  const [range, setRange] = useState("");
  const [current, setCurrent] = useState("");
  const [loadedSession, setLoadedSession] = useState<Session>();
  const [selected, setSelected] = useState(new Map<string, Choice>());
  const [focus, setFocus] = useState<Focus>();
  const jumpSequence = useRef(0);
  const rangeAnchors = useRef(new Map<string, Map<string, string>>());
  const [error, setError] = useState("");
  const [transcriptError, setTranscriptError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [revision, setRevision] = useState(0);
  const [panel, setPanel] = useState<WorkbenchPanel>();
  const [note, setNote] = useState("");
  const session = loadedSession?.id === current ? loadedSession : undefined;
  const visibleIndex = index?.sessions;
  const selectedGroups = useMemo(() => groupChoices(selected), [selected]);
  const choicesFor = (id: string) => selectedGroups.find((choices) => choices[0].sessionId === id) ?? [];
  const currentChoices = session ? choicesFor(session.id) : [];
  const hits = useMemo(() => {
    const terms = searchTerms(query);
    if (!session || !terms.length) return [];
    return Array.from(locateMessages(session.messages))
      .filter(({ message }) => matchesMessage(message, terms)).map(({ location }) => location);
  }, [query, session]);
  const activeJump = focus?.sessionId === session?.id ? focus : undefined;
  const hitAt = activeJump ? hits.findIndex((hit) => locationKey(hit) === locationKey(activeJump.location)) : -1;

  useEffect(() => {
    const controller = new AbortController();
    const navigationAtStart = jumpSequence.current;
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: query, harness, project });
      if (range) params.set("after", new Date(Date.now() - Number(range) * 86400000).toISOString());
      void api<Index>("/api/sessions?" + params, { signal: controller.signal }).then((value) => {
        if (controller.signal.aborted) return;
        setIndex(value);
        setIndexedQuery(query);
        setError("");
        if (navigationAtStart === jumpSequence.current) {
          setCurrent((id) => value.sessions.some((item) => item.id === id) ? id : value.sessions[0]?.id ?? "");
        }
      }).catch((failure) => { if (!controller.signal.aborted) setError(errorText(failure)); });
    }, query ? 160 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, harness, project, range, revision]);

  useEffect(() => {
    setLoadedSession(undefined);
    setTranscriptError("");
    if (!current) return;
    const controller = new AbortController();
    void api<Session>("/api/sessions/" + current, { signal: controller.signal }).then((loaded) => {
      if (!controller.signal.aborted) setLoadedSession(loaded);
    })
      .catch((failure) => { if (!controller.signal.aborted) setTranscriptError(errorText(failure)); });
    return () => controller.abort();
  }, [current, revision]);

  function goTo(sessionId: string, location?: MessageLocation) {
    const request = ++jumpSequence.current;
    setCurrent(sessionId);
    setFocus(location && { sessionId, location, request });
  }
  function stepMatch(step: number) {
    if (!session || !hits.length) return;
    const next = hitAt < 0 ? (step > 0 ? 0 : hits.length - 1) : (hitAt + step + hits.length) % hits.length;
    goTo(session.id, hits[next]);
  }
  const select = useCallback((owner: Session, scope: Scope, index: number, extend: boolean, checked: boolean) => {
    const scopeId = JSON.stringify(scope.path.map(({ id }) => id));
    const anchors = rangeAnchors.current.get(owner.id) ?? new Map<string, string>();
    const anchor = extend ? scope.items.findIndex((message) => message.id === anchors.get(scopeId)) : -1;
    const indices = anchor < 0 ? [index] : scope.positions
      .slice(Math.min(anchor, index), Math.max(anchor, index) + 1)
      .filter(({ hasBody, ordinal }) => hasBody || ordinal === index).map(({ ordinal }) => ordinal);
    anchors.set(scopeId, scope.items[index].id);
    rangeAnchors.current.set(owner.id, anchors);
    setSelected((previous) => saveChoices(previous, owner, scope, indices, checked));
  }, []);
  const addContext = useCallback((owner: Session, scope: Scope, indices: number[]) => {
    setSelected((previous) => saveChoices(previous, owner, scope, indices, true));
  }, []);
  function removeChoice(key: string) {
    setSelected((previous) => { const next = new Map(previous); next.delete(key); return next; });
  }
  function clearSession(id: string) {
    setSelected((previous) => new Map(Array.from(previous).filter(([, item]) => item.sessionId !== id)));
    rangeAnchors.current.delete(id);
  }
  function clearAll() {
    setSelected(new Map());
    setNote("");
    rangeAnchors.current.clear();
  }
  function openPreview(fromOverview: boolean) {
    if (selected.size) setPanel({ kind: "publish", share: toShare(selected), fromOverview });
  }
  const toggleTools = useCallback((id: string) => {
    setSelected((previous) => {
      const item = previous.get(id);
      if (!item) return previous;
      return new Map(previous).set(id, { ...item, includeTools: !item.includeTools });
    });
  }, []);
  const toggleSubagents = useCallback((owner: Session, scope: Scope, index: number, checked: boolean) => {
    setSelected((previous) => selectSubagents(previous, owner, scope, index, checked));
  }, []);
  async function scan() {
    setScanning(true);
    setError("");
    try {
      await post("/api/rescan", {});
      setRevision((number) => number + 1);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setScanning(false);
    }
  }

  return <div className="app">
    <header className="topbar">
      <Brand />
      <div className="top-actions">
        <button className="button quiet" type="button" onClick={() => setPanel({ kind: "sources" })}>本地来源{index?.issues.length ? " · " + index.issues.length : ""}</button>
        <button className="button" type="button" disabled={scanning} onClick={() => void scan()}>{scanning ? "正在扫描…" : "重新扫描"}</button>
      </div>
    </header>
    {error && <div className="notice danger" role="alert">{error}</div>}
    <main className="workspace">
      <aside className="sidebar">
        <div className="sidebar-controls">
          <h1>本地会话</h1>
          <label className="search"><span className="search-icon" aria-hidden="true" />
            <input type="search" aria-label="搜索会话" placeholder="搜索会话标题或消息" value={query} onChange={(event) => {
              setQuery(event.target.value); setFocus(undefined);
            }} />
          </label>
          <div className="filters">
            <select aria-label="筛选来源" value={harness} onChange={(event) => setHarness(event.target.value)}>
              <option value="">全部来源</option>{harnesses.map((name) => <option key={name} value={name}>{harnessNames[name]}</option>)}
            </select>
            <select aria-label="筛选日期" value={range} onChange={(event) => setRange(event.target.value)}>
              <option value="">不限日期</option><option value="7">最近 7 天</option><option value="30">最近 30 天</option>
            </select>
          </div>
          <select className="project-filter" aria-label="筛选项目" value={project} onChange={(event) => setProject(event.target.value)}>
            <option value="">全部项目</option>{index?.projects.map((name) => <option key={name} value={name} title={name}>{leaf(name)}</option>)}
          </select>
          <p className="result-count" aria-live="polite">{visibleIndex ? visibleIndex.length + " 条会话" : "正在扫描本地历史…"}</p>
        </div>
        <div className="session-list">{visibleIndex?.map((item) => {
          const hit = indexedQuery === query ? item.hit : undefined;
          return <button key={item.id} type="button" className={"session-row" + (current === item.id ? " active" : "")}
            aria-pressed={current === item.id} onClick={() => goTo(item.id, hit)}>
            <span className="session-top"><Badge harness={item.harness} /><small>{leaf(item.project) || "本地历史"}</small></span>
            <strong>{item.title}</strong><span className="session-meta"><small>{date(item.updatedAt)}</small><small>{item.messageCount} 条</small></span>
            {hit && <span className="search-excerpt">{hit.before}<mark>{hit.match}</mark>{hit.after}</span>}
          </button>;
        })}
          {visibleIndex?.length === 0 && <p className="empty-list">没有匹配的会话</p>}
        </div>
      </aside>
      <section className="conversation" aria-label="会话预览">
        {session ? <>
          <header className="conversation-heading"><Badge harness={session.harness} /><h2>{session.title}</h2>
            <div className="conversation-actions">
              <button type="button" className="button quiet" onClick={() => setSelected((previous) => selectAll(previous, session))}>全选本会话</button>
              <button type="button" className="button" onClick={() => setPanel({ kind: "quick-selection", session, transcriptSelection: selected })}>快速选择</button>
              {currentChoices.length > 0 && <>
                <button type="button" className="button" onClick={() => setPanel({ kind: "selection-detail", session })}>查看已选 ({currentChoices.length})</button>
                <button type="button" className="button quiet" onClick={() => clearSession(session.id)}>清空本会话</button>
              </>}
            </div>
            {session.project && <p title={session.project}>{session.project}</p>}
            {hits.length > 0 && <nav className="match-navigation" aria-label="会话内命中">
              <small aria-live="polite">{hitAt >= 0 ? `${hitAt + 1} / ${hits.length} 处命中` : `${hits.length} 处命中`}</small>
              <button type="button" className="button quiet" onClick={() => stepMatch(-1)}>上一处</button>
              <button type="button" className="button quiet" onClick={() => stepMatch(1)}>下一处</button>
            </nav>}
          </header>
          <div className="scroll-content"><Transcript key={session.id} items={session.messages} session={session}
            selected={panel?.kind === "quick-selection" ? panel.transcriptSelection : selected}
            onSelect={select} onContext={addContext} onTools={toggleTools} onSubagents={toggleSubagents} jump={activeJump} /></div>
        </> : <div className="empty-conversation">
          <strong>{transcriptError || (current ? "正在读取会话…" : index ? "选择一条会话" : "正在读取本地历史…")}</strong>
          {index && !current && <p>可搜索已有会话，或在本地来源中添加目录。</p>}
        </div>}
      </section>
    </main>
    <footer className="selection-bar">
      <div className="selection-management">
        <button className="button quiet" type="button" aria-describedby="selection-summary" disabled={!selected.size}
          onClick={() => setPanel({ kind: "selection-overview" })}>管理已选会话</button>
        <span id="selection-summary" className="selection-summary" role="status">
          共选 <strong>{selectedGroups.length}</strong> 个会话 · <strong>{selected.size}</strong> 条消息
        </span>
      </div>
      <button className="button primary" type="button" disabled={!selected.size} onClick={() => openPreview(false)}>预览并分享</button>
    </footer>
    {panel?.kind === "sources" && <SourcesPanel index={index} onClose={() => setPanel(undefined)} onAdd={() => setRevision((number) => number + 1)} />}
    {panel?.kind === "selection-overview" && <SelectionOverview groups={selectedGroups} total={selected.size}
      onOpen={(owner) => setPanel({ kind: "selection-detail", session: owner, fromOverview: true })}
      onRemove={clearSession} onClear={clearAll} onPublish={() => openPreview(true)} onClose={() => setPanel(undefined)} />}
    {panel?.kind === "selection-detail" && <SelectedPanel session={panel.session} choices={choicesFor(panel.session.id)}
      onRemove={removeChoice} onClear={() => clearSession(panel.session.id)}
      onBack={panel.fromOverview ? () => setPanel({ kind: "selection-overview" }) : undefined}
      onClose={() => setPanel(undefined)} onLocate={(choice) => {
        goTo(choice.sessionId, locationOf(choice.path, choice.message.id)); setPanel(undefined);
      }} />}
    {panel?.kind === "publish" && <PublishPanel share={panel.share} note={note} onNote={setNote}
      canPublish={Boolean(index?.canPublish)} onClose={() => setPanel(panel.fromOverview ? { kind: "selection-overview" } : undefined)} />}
    {panel?.kind === "quick-selection" && <QuickSelectPanel session={panel.session} selected={selected} onUpdate={setSelected}
      onClose={() => startTransition(() => setPanel((currentPanel) => currentPanel === panel ? undefined : currentPanel))} />}
  </div>;
}

function Reader({ id }: { id: string }) {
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
  const count = share?.sessions.reduce((total, session) => total + session.messages.length, 0);
  return <div className="reader">
    <header className="topbar"><Brand />{share && <a className="button primary" href={sharePath + "/download"}>下载 ZIP</a>}</header>
    {share ? <main className="reader-main">
      <header className="reader-heading"><h1>{share.title}</h1><p>{share.sessions.length} 个会话 · {count} 条消息</p></header>
      {share.note && <p className="reader-note">{share.note}</p>}
      <ShareContents share={share} imageBase={sharePath + "/images/"} shareApi={shareApi} />
    </main> : <p className="notice" role={error ? "alert" : "status"}>{error || "正在打开分享…"}</p>}
  </div>;
}

const sharePage = /^\/s\/([^/]+)$/.exec(window.location.pathname.slice(basePath.length));
createRoot(root).render(<StrictMode>{sharePage ? <Reader id={sharePage[1]} /> : <Workbench />}</StrictMode>);
