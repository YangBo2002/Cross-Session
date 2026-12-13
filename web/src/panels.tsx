import { startTransition, useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, ChevronDown, LocateFixed, Share2, X } from "lucide-react";
import { harnesses, harnessNames } from "../../src/harness.js";
import type { Harness, Message, Session } from "../../src/model.js";
import { errorText, post } from "./api.js";
import type { Index } from "./api.js";
import { date } from "./date.js";
import { localizedLabel, plural, t, useLanguage } from "./i18n.js";
import { Badge, Panel } from "./ui.js";
import { Transcript } from "./transcript.js";
import { choiceKey, locationOf, messageLabel, positions, queryGroups, requestText, selectQuery } from "./selection.js";
import type { Choice, QueryGroup } from "./selection.js";

export type SelectionSession = Pick<Session, "id" | "title" | "harness">;

export function SourcesPanel({ index, onClose, onAdd }: { index?: Index; onClose: () => void; onAdd: () => void }) {
  useLanguage();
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
  return <Panel title={t("本地来源", "Local sources")} onClose={onClose}>
    <div className="source-panel">
      <ul className="source-counts">{harnesses.map((name) =>
        <li key={name}><Badge harness={name} /><strong>{index?.totals[name] ?? 0}</strong></li>)}</ul>
      <form className="source-form" onSubmit={submit}>
        <label>{t("来源", "Source")}<select value={harness} onChange={(event) => setHarness(event.target.value as Harness)}>
          {harnesses.map((name) => <option key={name} value={name}>{harnessNames[name]}</option>)}</select></label>
        <label>{t("本地目录或文件", "Local folder or file")}<input placeholder="~/path/to/sessions" value={path} onChange={(event) => setPath(event.target.value)} required /></label>
        <button className="button primary" disabled={busy}>{busy ? t("正在扫描…", "Scanning…") : t("添加并扫描", "Add and scan")}</button>
      </form>
      {failure && <p role="alert" className="danger">{localizedLabel(failure)}</p>}
      {!!index?.roots.length && <ul className="source-paths">{index.roots.map((root, index) =>
        <li key={root.harness + root.path + index}><Badge harness={root.harness} /><code>{root.path}</code></li>)}</ul>}
      {!!index?.issues.length && <section className="issues"><h3>{t("读取状态", "Scan issues")}</h3>
        {index.issues.map((issue, index) => <p key={issue.harness + issue.path + index}><strong>{harnessNames[issue.harness]}</strong> {localizedLabel(issue.detail)}<small>{issue.path}</small></p>)}
      </section>}
    </div>
  </Panel>;
}

export function SelectedPanel({ session, choices, onRemove, onLocate, onClear, onBack, onClose }: {
  session: SelectionSession; choices: Choice[]; onRemove: (key: string) => void;
  onLocate: (choice: Choice) => void; onClear: () => void; onBack?: () => void; onClose: () => void;
}) {
  useLanguage();
  return <Panel title={t("本会话已选消息", "Selected messages")} onClose={onClose}>
    <div className="chosen-panel">
      {onBack && <button className="button quiet selection-back" type="button" onClick={onBack}><ArrowLeft />{t("返回已选会话", "Back to selected sessions")}</button>}
      <div className="selection-panel-toolbar">
        <h3><Badge harness={session.harness} /><span>{localizedLabel(session.title)}</span></h3>
        {choices.length > 0 && <button className="button quiet clear" type="button" onClick={onClear}>{t("清空本会话", "Clear session")}</button>}
      </div>
      {choices.length ? <ul>{choices.map((item) => {
        const key = choiceKey(item.sessionId, locationOf(item.path, item.message.id));
        const branch = item.path.at(-1);
        return <li key={key}>
          <div><small>{branch ? localizedLabel(branch.title) : (item.message.role === "user" ? t("用户", "User") : t("助手", "Assistant"))} {date(item.message.at)}</small>
            <p>{messageLabel(item.message)}</p></div>
          <button className="button quiet" type="button" onClick={() => onLocate(item)}><LocateFixed />{t("定位", "Go to")}</button>
          <button className="button quiet clear" type="button" onClick={() => onRemove(key)}><X />{t("撤选", "Deselect")}</button>
        </li>;
      })}</ul> : <p className="selection-empty">{t("本会话暂无已选消息", "No messages selected in this session")}</p>}
    </div>
  </Panel>;
}

export function SelectionOverview({ groups, total, onOpen, onRemove, onClear, onPublish, onClose }: {
  groups: Choice[][]; total: number; onOpen: (session: SelectionSession) => void; onRemove: (id: string) => void;
  onClear: () => void; onPublish: () => void; onClose: () => void;
}) {
  useLanguage();
  return <Panel title={t("已选会话", "Selected sessions")} onClose={onClose}>
    <div className="chosen-panel">
      <div className="selection-panel-toolbar">
        <p aria-live="polite">{t(`${groups.length} 个会话`, plural(groups.length, "session", "sessions"))} · {t(`${total} 条已选消息`, plural(total, "selected message", "selected messages"))}</p>
        {total > 0 && <div className="selection-actions">
          <button className="button quiet clear" type="button" onClick={onClear}>{t("清空全部已选", "Clear all")}</button>
          <button className="button primary" type="button" onClick={onPublish}><Share2 />{t("预览并分享", "Preview & share")}</button>
        </div>}
      </div>
      {groups.length ? <ul className="selection-session-list">{groups.map((group) => {
        const { sessionId, sessionTitle, harness } = group[0];
        return <li key={sessionId}>
          <div><h3><Badge harness={harness} /><span>{localizedLabel(sessionTitle)}</span></h3>
            <small>{t(`${group.length} 条已选消息`, plural(group.length, "selected message", "selected messages"))}</small></div>
          <div className="selection-actions overview-row-actions">
            <button className="button quiet" type="button" onClick={() => onOpen({ id: sessionId, title: sessionTitle, harness })}>{t("查看消息", "View messages")}</button>
            <button className="button quiet clear" type="button" onClick={() => onRemove(sessionId)}>{t("移除会话", "Remove session")}</button>
          </div>
        </li>;
      })}</ul> : <p className="selection-empty">{t("暂无已选会话", "No sessions selected")}</p>}
    </div>
  </Panel>;
}

const queryPageSize = 24;
const replyPageSize = 8;
const promptPreviewLength = 320;
type QuickDetail = "query" | "answers";

function PageControls({ page, count, pageSize, kind, onPage }: {
  page: number; count: number; pageSize: number; kind: QuickDetail; onPage: (page: number) => void;
}) {
  const pageCount = Math.ceil(count / pageSize);
  if (pageCount <= 1) return null;
  const label = kind === "query" ? t("提问分页", "Prompt pagination") : t("回复分页", "Reply pagination");
  const total = kind === "query" ? t(`共 ${count} 条提问`, plural(count, "prompt", "prompts"))
    : t(`共 ${count} 条回复`, plural(count, "reply", "replies"));
  return <nav className="quick-pagination" aria-label={label}>
    <small aria-live="polite">{total} <span aria-hidden="true">·</span> {t(`第 ${page + 1} / ${pageCount} 页`, `Page ${page + 1} of ${pageCount}`)}</small>
    <div className="quick-page-actions">
      <button type="button" className="button" disabled={page === 0} onClick={() => onPage(page - 1)}>{t("上一页", "Previous")}</button>
      <button type="button" className="button" disabled={page + 1 >= pageCount} onClick={() => onPage(page + 1)}>{t("下一页", "Next")}</button>
    </div>
  </nav>;
}

function QuickReplies({ answers }: { answers: Message[] }) {
  const [page, setPage] = useState(0);
  const visible = useMemo(() => answers.slice(page * replyPageSize, (page + 1) * replyPageSize), [answers, page]);
  return <>
    <PageControls page={page} count={answers.length} pageSize={replyPageSize} kind="answers" onPage={setPage} />
    <Transcript items={visible} />
  </>;
}

function QuickQuery({ query, answers, checked, partial, detail, onDetail, onCheck }: {
  query: Message; answers: Message[]; checked: boolean; partial: boolean; detail?: QuickDetail;
  onDetail: (detail: QuickDetail) => void; onCheck: (value: boolean) => void;
}) {
  const queryItems = useMemo(() => [query], [query]);
  const id = useId();
  const text = requestText(query);
  const snippet = text.slice(0, promptPreviewLength)
    .replace(/!\[([^\]]*)\]\(cross-session-image:[a-f0-9]{32}\)/g, "$1").trimEnd();
  const hasMore = text.length > promptPreviewLength;
  const hasRichPrompt = hasMore || Boolean(query.attachments.length) || text !== query.text.trim() || /[\n`*_~\[\]]/.test(snippet);
  return <article className="quick-query">
    <input type="checkbox" id={id} ref={(input) => { if (input) input.indeterminate = partial; }} checked={checked}
      aria-label={t("选中提问和回复 ", "Select prompt and replies for ") + messageLabel(query)} onChange={(event) => onCheck(event.currentTarget.checked)} />
    {detail === "query" ? <Transcript items={queryItems} /> : <label htmlFor={id} className="quick-query-preview">
      <span>{snippet || messageLabel(query)}{hasMore ? "…" : ""}</span>
      {query.attachments.length > 0 && <small>{t(`${query.attachments.length} 个附件`, plural(query.attachments.length, "attachment", "attachments"))}</small>}
    </label>}
    {hasRichPrompt && <button type="button" className="context-button quick-full-query" aria-expanded={detail === "query"}
      onClick={() => onDetail("query")}>{detail === "query" ? t("收起完整提问", "Collapse prompt") : t("查看完整提问", "Show full prompt")}</button>}
    {answers.length ? <details className="quick-answers" open={detail === "answers"}>
      <summary onClick={(event) => { event.preventDefault(); onDetail("answers"); }}>
        <ChevronDown />{detail === "answers" ? t("收起", "Hide") : t("展开", "Show")} {t(`${answers.length} 条回复`, plural(answers.length, "reply", "replies"))}
      </summary>
      {detail === "answers" && <QuickReplies answers={answers} />}
    </details> : <small className="quick-no-answer">{t("暂无回复", "No replies yet")}</small>}
  </article>;
}

type QuickSelectProps = {
  session: Session; selected: Map<string, Choice>; onUpdate: (update: (previous: Map<string, Choice>) => Map<string, Choice>) => void;
};

export function QuickSelectPanel({ onClose, ...props }: QuickSelectProps & { onClose: () => void }) {
  useLanguage();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let render = 0;
    const paint = requestAnimationFrame(() => {
      render = requestAnimationFrame(() => startTransition(() => setReady(true)));
    });
    return () => { cancelAnimationFrame(paint); cancelAnimationFrame(render); };
  }, []);
  return <Panel title={t("快速选择", "Quick select")} className="quick-select-dialog" onClose={onClose}>
    {ready ? <QuickSelectBody {...props} /> : <p className="panel-note" role="status">{t("正在读取提问…", "Loading prompts…")}</p>}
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
    <p className="quick-tip">{t("勾选提问时会一并选中相关回复。展开可查看回复内容。", "Select a prompt to include its replies. Use Show to read them first.")}</p>
    <PageControls page={page} count={groups.length} pageSize={queryPageSize} kind="query" onPage={changePage} />
    {groups.slice(page * queryPageSize, (page + 1) * queryPageSize).map((group) => {
      const query = scope.items[group.query];
      const chosen = isSelected(group.query);
      const checked = chosen && group.answers.every(isSelected);
      return <QuickQuery key={query.id} query={query} answers={group.answers.map((index) => scope.items[index])}
        checked={checked} partial={chosen && !checked} detail={detail?.query === group.query ? detail.kind : undefined}
        onDetail={(kind) => setDetail((current) => current?.query === group.query && current.kind === kind
          ? undefined : { query: group.query, kind })} onCheck={(value) => toggle(group, value)} />;
    })}
    {!groups.length && <p>{t("此会话没有用户提问", "This session has no user prompts.")}</p>}
  </div>;
}
