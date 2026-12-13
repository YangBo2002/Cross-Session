import { Fragment, memo, useEffect, useMemo, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import { CalendarDays, Check, ChevronDown, Database, Folder, Layers, LoaderCircle, MessageSquare,
  PanelLeftClose, RefreshCw, Search, SearchX, X } from "lucide-react";
import { harnesses, harnessNames } from "../../src/harness.js";
import type { MessageLocation, SessionSummary } from "../../src/model.js";
import { leaf } from "./api.js";
import type { Index } from "./api.js";
import { date, sessionDay, sessionTime } from "./date.js";
import { localizedLabel, t, useLanguage } from "./i18n.js";
import { Brand, HarnessIcon, LanguageSwitch } from "./ui.js";

function Filter({ label, defaultLabel, value, onChange, icon, options }: {
  label: string; defaultLabel: string; value: string; onChange: (value: string) => void; icon: ReactNode; options: Map<string, string>;
}) {
  const description = t("筛选" + label, "Filter by " + label.toLowerCase());
  return <label className={"filter" + (value ? " applied" : "")} title={value ? options.get(value) : description}>
    {icon}<span>{options.get(value) || label}</span><ChevronDown />
    <select aria-label={description} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{defaultLabel}</option>
      {Array.from(options, ([id, name]) => <option key={id} value={id} title={id}>{name}</option>)}
    </select>
  </label>;
}

type Navigate = (id: string, location?: MessageLocation) => void;

const SessionRow = memo(function SessionRow({ item, group, active, count, showHit, onOpen }: {
  item: SessionSummary; group: string; active: boolean; count: number; showHit: boolean; onOpen: Navigate;
}) {
  useLanguage();
  const hit = showHit ? item.hit : undefined;
  const title = localizedLabel(item.title);
  return <button type="button" className={"session-row" + (active ? " active" : "")} aria-pressed={active}
    title={title} onClick={() => onOpen(item.id, hit)}>
    <HarnessIcon harness={item.harness} />
    <span className="session-info">
      <span className="session-top"><strong>{title}</strong>
        <time title={date(item.updatedAt)}>{sessionTime(item.updatedAt, group)}</time></span>
      <span className="session-meta">
        <span>{harnessNames[item.harness]}</span>
        {item.project && <span className="project-name" title={item.project}>{leaf(item.project)}</span>}
        {count ? <span className="chosen-count"><Check />{t(`已选 ${count}`, `${count} selected`)}</span> :
          <span className="message-count"><MessageSquare />{item.messageCount}</span>}
      </span>
    </span>
    {hit && <span className="search-excerpt">{hit.before}<mark>{hit.match}</mark>{hit.after}</span>}
  </button>;
});

const SessionRows = memo(function SessionRows({ items, current, counts, onOpen, showHit }: {
  items: SessionSummary[]; current: string; counts: Map<string, number>; onOpen: Navigate; showHit: boolean;
}) {
  const language = useLanguage();
  const groups = useMemo(() => {
    const today = new Date();
    return items.map((item) => sessionDay(item.updatedAt, today));
  }, [items, language]);
  return items.map((item, index) => <Fragment key={item.id}>
    {groups[index - 1] !== groups[index] && <h2 className="session-group">{groups[index]}</h2>}
    <SessionRow item={item} group={groups[index]} active={item.id === current} onOpen={onOpen}
      count={counts.get(item.id) ?? 0} showHit={showHit} />
  </Fragment>);
});

const sources = new Map(harnesses.map((key) => [key, harnessNames[key]]));
const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K";

export function Sidebar({ index, current, searchRef, query, onQuery, indexedQuery, harness, onHarness, range, onRange,
  project, onProject, onReset, onCollapse, onSources, scanning, onScan, onOpen, counts }: {
  index?: Index; current: string; searchRef: RefObject<HTMLInputElement | null>; query: string; indexedQuery: string;
  harness: string; range: string; project: string; onQuery: (text: string) => void; onHarness: (value: string) => void;
  onRange: (value: string) => void; onProject: (value: string) => void; onReset: () => void; onCollapse: () => void;
  onSources: () => void; scanning: boolean; onScan: () => void; onOpen: Navigate; counts: Map<string, number>;
}) {
  const language = useLanguage();
  const dates = useMemo(() => new Map([
    ["7", t("最近 7 天", "Last 7 days")], ["30", t("最近 30 天", "Last 30 days")],
  ]), [language]);
  const list = useRef<HTMLDivElement>(null);
  const filtered = Boolean(query || harness || range || project);
  useEffect(() => { list.current?.scrollTo(0, 0); }, [indexedQuery, harness, range, project]);
  const projects = useMemo(() => new Map(index?.projects.map((path) => [path, leaf(path)])), [index]);
  return <aside className="sidebar" aria-label={t("本地会话", "Local sessions")} id="sessions">
    <div className="sidebar-head">
      <Brand />
      <LanguageSwitch />
      <button className="button quiet icon collapse" aria-label={t("收起侧栏", "Collapse sidebar")}
        title={t("收起侧栏", "Collapse sidebar")} onClick={onCollapse}><PanelLeftClose /></button>
    </div>
    <div className="sidebar-controls">
      <label className="search">
        <Search />
        <input ref={searchRef} type="search" aria-label={t("搜索会话", "Search sessions")}
          placeholder={t("搜索会话或消息", "Search sessions or messages")} value={query}
          onChange={(event) => onQuery(event.target.value)} />
        {!query && <kbd>{shortcut}</kbd>}
      </label>
      <div className="filters">
        <Filter icon={<Layers />} label={t("来源", "Source")} defaultLabel={t("全部来源", "All sources")} value={harness} onChange={onHarness} options={sources} />
        <Filter icon={<Folder />} label={t("项目", "Project")} defaultLabel={t("全部项目", "All projects")} value={project} onChange={onProject} options={projects} />
        <Filter icon={<CalendarDays />} label={t("日期", "Date")} defaultLabel={t("不限日期", "Any date")} value={range} onChange={onRange} options={dates} />
      </div>
    </div>
    <div className="result-heading">
      <h1>{filtered ? t("筛选结果", "Results") : t("本地会话", "Local sessions")}</h1>
      <span aria-live="polite">{index ? <>{index.sessions.length}<span className="sr-only">{t(" 条会话", index.sessions.length === 1 ? " session" : " sessions")}</span></> : t("正在扫描…", "Scanning…")}</span>
      {filtered && <button className="context-button" onClick={onReset}><X />{t("清除筛选", "Clear filters")}</button>}
    </div>
    <div className="session-list" ref={list}>
      {index && <SessionRows items={index.sessions} current={current} counts={counts} onOpen={onOpen} showHit={indexedQuery === query} />}
      {!index && <div className="scanning"><LoaderCircle className="spin" />{t("正在读取本地历史…", "Loading local history…")}</div>}
      {index?.sessions.length === 0 && <div className="empty-list">
        <SearchX /><strong>{filtered ? t("没有匹配的会话", "No matching sessions") : t("还没有本地会话", "No local sessions yet")}</strong>
        <button className="button" onClick={filtered ? onReset : onSources}>
          {filtered ? t("显示全部会话", "Show all sessions") : t("添加本地来源", "Add a local source")}
        </button>
      </div>}
    </div>
    <div className="sidebar-foot">
      <button className="button quiet" onClick={onSources}>
        <Database />{t("本地来源", "Local sources")}{!!index?.issues.length &&
          <span className="issue-count" title={t("来源读取异常", "Problems reading local sources")}>{index.issues.length}</span>}
      </button>
      <button className="button quiet" onClick={onScan} disabled={scanning}
        title={index && t("上次扫描 ", "Last scanned ") + date(index.scannedAt)}>
        <RefreshCw className={scanning ? "spin" : ""} />{scanning ? t("正在扫描…", "Scanning…") : t("重新扫描", "Rescan")}
      </button>
    </div>
  </aside>;
}
