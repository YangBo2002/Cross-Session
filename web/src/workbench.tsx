import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowUp, CheckSquare, ChevronLeft, Folder, Layers, ListChecks, MessageSquare, MessagesSquare,
  PanelLeftOpen, Share2, SquareMinus, Zap } from "lucide-react";
import type { MessageLocation, Session, Share } from "../../src/model.js";
import { locateMessages, locationKey, matchesMessage, searchTerms } from "../../src/search.js";
import { api, errorText, post } from "./api.js";
import type { Index } from "./api.js";
import { localizedLabel, plural, t, useLanguage } from "./i18n.js";
import { locationOf, groupChoices, saveChoices, selectAll, selectSubagents, sessionFullySelected, toShare } from "./selection.js";
import type { Choice, Scope } from "./selection.js";
import type { Jump } from "./message-card.js";
import { Badge } from "./ui.js";
import { Transcript } from "./transcript.js";
import { PublishPanel } from "./share.js";
import { SourcesPanel, SelectedPanel, SelectionOverview, QuickSelectPanel } from "./panels.js";
import type { SelectionSession } from "./panels.js";
import { Sidebar } from "./sidebar.js";

type Focus = Jump & { sessionId: string };
type WorkbenchPanel = { kind: "sources" | "selection-overview" }
  | { kind: "selection-detail"; session: SelectionSession; fromOverview?: boolean }
  | { kind: "quick-selection"; session: Session; transcriptSelection: Map<string, Choice> }
  | { kind: "publish"; share: Share; fromOverview: boolean };

export function Workbench() {
  const language = useLanguage();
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
  const [draftTitle, setDraftTitle] = useState<string>();
  const [collapsed, setCollapsed] = useState(false);
  const [reading, setReading] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const session = loadedSession?.id === current ? loadedSession : undefined;
  const selectedGroups = useMemo(() => groupChoices(selected), [selected]);
  const choicesFor = (id: string) => selectedGroups.find((choices) => choices[0].sessionId === id) ?? [];
  const currentChoices = session ? choicesFor(session.id) : [];
  const allSelected = useMemo(() => Boolean(session && currentChoices.length >= session.messages.length
    && sessionFullySelected(selected, session)), [session, currentChoices.length, selected]);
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
  }, [query, harness, project, range, revision, language]);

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

  const goTo = useCallback((sessionId: string, location?: MessageLocation) => {
    setReading(true);
    const request = ++jumpSequence.current;
    setCurrent(sessionId);
    setFocus(location && { sessionId, location, request });
  }, []);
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
    setDraftTitle(undefined);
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

  const counts = useMemo(() => new Map(selectedGroups.map((group) => [group[0].sessionId, group.length])), [selectedGroups]);
  const summary = index?.sessions.find((item) => item.id === current);
  const title = session && localizedLabel(session.title);
  useEffect(() => {
    if (!selected.size) {
      setDraftTitle(undefined);
      setNote("");
    }
  }, [selected.size]);
  function resetFilters() {
    setQuery(""); setHarness(""); setProject(""); setRange(""); setFocus(undefined);
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (panel || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      flushSync(() => { setCollapsed(false); setReading(false); });
      searchRef.current?.focus();
      searchRef.current?.select();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [panel]);
  return <div className={"app" + (collapsed ? " collapsed" : "") + (reading ? " reading" : "")}>
    {error && <div className="notice danger" role="alert">{error}<button className="button quiet" onClick={() => void scan()}>{t("重试", "Retry")}</button></div>}
    <Sidebar index={index} current={current} query={query} indexedQuery={indexedQuery} searchRef={searchRef}
      onQuery={(text) => { setQuery(text); setFocus(undefined); }} harness={harness} onHarness={setHarness}
      project={project} onProject={setProject} range={range} onRange={setRange} onReset={resetFilters}
      onCollapse={() => setCollapsed(true)} onOpen={goTo} counts={counts} scanning={scanning} onScan={scan}
      onSources={() => setPanel({ kind: "sources" })} />
    <main className="conversation" aria-label={t("会话预览", "Session preview")}>
      <header className="conversation-heading">
        <button className="button quiet icon expand" title={t("展开侧栏", "Expand sidebar")} aria-label={t("展开侧栏", "Expand sidebar")} onClick={() => setCollapsed(false)}><PanelLeftOpen /></button>
        <button className="button quiet icon back" aria-label={t("返回会话列表", "Back to sessions")} onClick={() => setReading(false)}><ChevronLeft /></button>
        {session && <>
          <div className="session-heading">
            <h2 title={title}>{title}</h2>
            <div className="session-details">
              <Badge harness={session.harness} />
              {session.project && <span className="path" title={session.project}><Folder /><span><bdi dir="ltr">{session.project}</bdi></span></span>}
              {summary && <span><MessageSquare />{t(`${summary.messageCount} 条消息`, plural(summary.messageCount, "message", "messages"))}</span>}
            </div>
          </div>
          <div className="batch-actions">
            <button type="button" className="button" aria-pressed={allSelected ? true : currentChoices.length ? "mixed" : false}
              title={allSelected ? t("取消当前会话的全部选择", "Clear the selection in this session")
                : t("选中当前会话的全部消息、工具活动和子代理记录", "Select all messages, tool calls and subagent activity in this session")}
              onClick={() => {
                if (allSelected) clearSession(session.id);
                else setSelected((previous) => selectAll(previous, session));
              }}>
              {allSelected ? <SquareMinus /> : <CheckSquare />}
              <span>{allSelected ? t("取消全选", "Deselect all") : t("全选本会话", "Select all")}</span>
            </button>
            <button type="button" className="button tinted" onClick={() => setPanel({ kind: "quick-selection", session, transcriptSelection: selected })}>
              <Zap />{t("快速选择", "Quick select")}
            </button>
          </div>
        </>}
      </header>
      {session && hits.length > 0 && <nav className="match-navigation" aria-label={t("会话内命中", "Matches in this session")}>
        <small aria-live="polite">{hitAt >= 0
          ? t(`${hitAt + 1} / ${hits.length} 处命中`, `Match ${hitAt + 1} of ${hits.length}`)
          : t(`${hits.length} 处命中`, plural(hits.length, "match", "matches"))}</small>
        <button type="button" className="button quiet icon" aria-label={t("上一处", "Previous match")} title={t("上一处", "Previous match")} onClick={() => stepMatch(-1)}><ArrowUp /></button>
        <button type="button" className="button quiet icon" aria-label={t("下一处", "Next match")} title={t("下一处", "Next match")} onClick={() => stepMatch(1)}><ArrowDown /></button>
      </nav>}
      {session && !summary && <div className="match-navigation">{t("当前会话不在筛选结果中", "This session is outside the current filters.")}
        <button className="context-button" onClick={resetFilters}>{t("清除筛选", "Clear filters")}</button></div>}
      {session ? <div className="scroll-content" key={session.id}>
        <Transcript items={session.messages} session={session}
          selected={panel?.kind === "quick-selection" ? panel.transcriptSelection : selected}
          onSelect={select} onContext={addContext} onTools={toggleTools} onSubagents={toggleSubagents} jump={activeJump} />
      </div> : <div className="empty-conversation">
          <MessagesSquare />
          <strong>{transcriptError || (current ? t("正在读取会话…", "Loading session…")
            : index ? t("选择一条会话", "Select a session") : error || t("正在读取本地历史…", "Loading local history…"))}</strong>
          {index && !current && <p>{t("可搜索已有会话，或在本地来源中添加目录。", "Search your sessions or add a folder in Local sources.")}</p>}
          {transcriptError && <button className="button" onClick={() => void scan()}>{t("重新扫描会话", "Rescan sessions")}</button>}
      </div>}
    </main>
    <footer className="selection-bar">
      {session && currentChoices.length > 0 ? <div className="conversation-actions">
        <button type="button" className="button quiet" onClick={() => setPanel({ kind: "selection-detail", session })}>
          <ListChecks />{t("查看已选", "View selected")} ({currentChoices.length})
        </button>
        <button type="button" className="button quiet clear" onClick={() => clearSession(session.id)}
          title={t("取消当前会话的全部选择", "Clear the selection in this session")}>{t("清空本会话", "Clear session")}</button>
      </div> : <div className="selection-hint">{t("按住", "Hold")} <kbd>Shift</kbd> {t("可连续选择消息", "to select a range")}</div>}
      <div className="selection-management">
        <span id="selection-summary" className="selection-summary" role="status">
          {language === "zh"
            ? <>共选 <strong>{selectedGroups.length}</strong> 个会话 · <strong>{selected.size}</strong> 条消息</>
            : <><strong>{selectedGroups.length}</strong> {selectedGroups.length === 1 ? "session" : "sessions"} · <strong>{selected.size}</strong> {selected.size === 1 ? "message" : "messages"}</>}
        </span>
        <button className="button" type="button" aria-describedby="selection-summary" disabled={!selected.size}
          onClick={() => setPanel({ kind: "selection-overview" })}><Layers />{t("管理已选会话", "Manage selection")}</button>
      </div>
      <button className="button primary" type="button" disabled={!selected.size} onClick={() => openPreview(false)}><Share2 />{t("预览并分享", "Preview & share")}</button>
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
      title={draftTitle ?? panel.share.title} onTitle={setDraftTitle} count={selected.size}
      canPublish={Boolean(index?.canPublish)} onClose={() => setPanel(panel.fromOverview ? { kind: "selection-overview" } : undefined)} />}
    {panel?.kind === "quick-selection" && <QuickSelectPanel session={panel.session} selected={selected} onUpdate={setSelected}
      onClose={() => startTransition(() => setPanel((currentPanel) => currentPanel === panel ? undefined : currentPanel))} />}
  </div>;
}
