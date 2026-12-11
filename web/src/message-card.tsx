import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import Markdown, { defaultUrlTransform } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import type { Message, MessageLocation, ToolRecord } from "../../src/model.js";
import { locationKey } from "../../src/search.js";
import { date } from "./date.js";
import { hasBody, locationOf, positions } from "./selection.js";
import type { Scope } from "./selection.js";

function Fold({ label, count, className, children, reveal }: {
  label: string; count?: number; className: string; children: ReactNode; reveal?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const fold = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (reveal !== undefined && fold.current) {
      fold.current.open = true;
      setExpanded(true);
    }
  }, [reveal]);
  return <details ref={fold} className={className} onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>{label}{count !== undefined && <span>{count}</span>}</summary>
    {expanded && children}
  </details>;
}

function ToolRecords({ records }: { records: ToolRecord[] }) {
  return <div className="tool-list">{records.map((tool) => <section key={tool.id} className="tool-record">
    <div className="tool-heading"><code>{tool.name}</code>{tool.failed && <span>失败</span>}</div>
    {tool.input !== undefined && <><small>输入</small><pre>{tool.input}</pre></>}
    {tool.output !== undefined && <><small>结果</small><pre>{tool.output}</pre></>}
  </section>)}</div>;
}

export type LoadTools = (key: string) => Promise<ToolRecord[]>;

function SharedToolRecords({ load, messageKey }: { load: LoadTools; messageKey: string }) {
  const [result, setResult] = useState<{ records: ToolRecord[] } | { error: true }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void load(messageKey).then((records) => { if (active) setResult({ records }); })
      .catch(() => { if (active) setResult({ error: true }); });
    return () => { active = false; };
  }, [load, messageKey, attempt]);
  if (!result) return <p role="status">正在加载工具记录…</p>;
  if ("error" in result) return <p role="alert">工具记录加载失败 <button type="button" className="context-button"
    onClick={() => { setResult(undefined); setAttempt((previous) => previous + 1); }}>重试</button></p>;
  return <ToolRecords records={result.records} />;
}

const imageMarker = /^cross-session-image:([a-f0-9]{32})$/;

function ImagePreview({ src, alt }: { src: string; alt?: string }) {
  const [failed, setFailed] = useState(false);
  return failed
    ? <span className="image-missing">原图不可用{alt ? " · " + alt : ""}</span>
    : <img className="message-image" src={src} alt={alt || "会话图片"} loading="lazy" onError={() => setFailed(true)} />;
}

const MessageBody = memo(function MessageBody({ text, imageBase }: { text: string; imageBase: string }) {
  const footnotePrefix = "message-" + useId() + "-";
  const footnoteLabel = footnotePrefix + "footnotes";
  return <div className="markdown"><Markdown
    remarkPlugins={[remarkGfm]}
    rehypePlugins={[rehypeHighlight]}
    remarkRehypeOptions={{
      clobberPrefix: footnotePrefix, footnoteLabel: "脚注", footnoteBackLabel: () => "返回脚注引用",
    }}
    urlTransform={(url, key) => key === "src" && imageMarker.test(url) ? url : defaultUrlTransform(url)}
    components={{
      a: ({ node: _node, "aria-describedby": label, ...props }) =>
        <a {...props} aria-describedby={label === "footnote-label" ? footnoteLabel : label} />,
      h2: ({ node: _node, id, ...props }) => <h2 {...props} id={id === "footnote-label" ? footnoteLabel : id} />,
      table: ({ node: _node, ...props }) =>
        <div className="markdown-table" role="region" aria-label="表格" tabIndex={0}><table {...props} /></div>,
      img: ({ src, alt }) => {
        const id = src ? imageMarker.exec(src)?.[1] : undefined;
        return src && <ImagePreview key={src} src={id ? imageBase + id : src} alt={alt} />;
      },
    }}>{text}</Markdown></div>;
});

export type Jump = { location: MessageLocation; request: number };

type Controls = {
  includeTools?: boolean; includeSubagents?: boolean;
  onSelect?: (extend: boolean, checked: boolean) => void; onTools?: () => void; onSubagents?: (checked: boolean) => void;
  onContext?: () => void;
};
type TranscriptControls = (scope: Scope, index: number) => Controls;

function MessageCard({ message, includeTools, includeSubagents, onSelect, onTools, onSubagents,
  onContext, imageBase, toolsExpanded, jump, scope, position, controls, loadTools }: Controls & {
  message: Message; imageBase: string; toolsExpanded?: boolean; jump?: Jump;
  scope: Scope; position: Scope["positions"][number]; controls?: TranscriptControls; loadTools?: LoadTools;
}) {
  const selected = includeTools !== undefined;
  const time = date(message.at);
  const hasContent = hasBody(message);
  const label = hasContent ? (message.role === "user" ? "用户" : "助手")
    : message.subagents?.length ? message.tools[0]?.name || "子代理活动" : "工具活动";
  const images = message.attachments.filter((item) => item.imageId && !item.inline);
  const otherAttachments = message.attachments.filter((item) => !item.imageId);
  const tools = loadTools ? <SharedToolRecords load={loadTools} messageKey={locationKey(locationOf(scope.path, message.id))} />
    : <ToolRecords records={message.tools} />;
  const card = useRef<HTMLElement>(null);
  const target = jump?.location.branch.length === 0 && jump.location.messageId === message.id ? jump.request : undefined;
  useEffect(() => {
    if (target === undefined) return;
    const frame = requestAnimationFrame(() => card.current?.scrollIntoView({ block: "center", inline: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return <article ref={card} className={"message " + message.role + (hasContent ? "" : " activity")
    + (selected ? " selected" : "") + (target !== undefined ? " located-message" : "")}>
    <header className="message-header">
      <span className="role-label">{label}</span>
      {time && <time dateTime={new Date(message.at!).toISOString()}>{time}</time>}
      {onSelect && <label className="select-message" title="按住 Shift 可连选"><input type="checkbox" checked={selected} onChange={(event) =>
        onSelect(event.nativeEvent instanceof MouseEvent && event.nativeEvent.shiftKey, event.currentTarget.checked)} /><span>选中</span></label>}
    </header>
    {message.text && <MessageBody text={message.text} imageBase={imageBase} />}
    {images.length > 0 && <div className="image-attachments">{images.map((item, index) =>
      <ImagePreview key={index + "-" + item.imageId} src={imageBase + item.imageId} alt={item.name} />)}</div>}
    {otherAttachments.length > 0 && <ul className="attachments">{otherAttachments.map((item, index) =>
      <li key={index}>{item.name} <span>{item.type}</span></li>)}</ul>}
    <div className="message-actions">
      {selected && onTools && message.tools.length > 0 && hasContent &&
        <label className="include-tools"><input type="checkbox" checked={includeTools} onChange={onTools} />随消息分享工具记录</label>}
      {selected && onSubagents && Boolean(message.subagents?.length) &&
        <label className="include-tools"><input type="checkbox" checked={includeSubagents}
          onChange={(event) => onSubagents(event.currentTarget.checked)} />随消息分享子代理记录</label>}
      {selected && onContext && <button type="button" className="context-button" title="前后各补选 1 条可用消息" onClick={onContext}>补选上下文</button>}
    </div>
    {message.subagents?.map((child) => {
      const childJump = jump?.location.branch[0] === child.id ? {
        request: jump.request, location: { ...jump.location, branch: jump.location.branch.slice(1) },
      } : undefined;
      return <Fold key={child.id} label={child.title} className="subagent-details" reveal={childJump?.request}>
        <MessageTranscript items={child.messages} imageBase={imageBase} controls={controls} jump={childJump} loadTools={loadTools}
          path={[...scope.path, { id: child.id, title: child.title, messageId: message.id, at: message.at, position }]} />
      </Fold>;
    })}
    {message.tools.length > 0 && (toolsExpanded ? tools
      : <Fold label="工具记录" count={message.tools.length} className="tool-details">{tools}</Fold>)}
  </article>;
}

const rootPath: Scope["path"] = [];

export default function MessageTranscript({ items, imageBase, controls, jump, loadTools, path = rootPath }: {
  items: Message[]; imageBase: string; controls?: TranscriptControls; jump?: Jump; loadTools?: LoadTools; path?: Scope["path"];
}) {
  const scope = useMemo(() => ({ items, path, positions: positions(items) }), [items, path]);
  const rows: { start: number; items: Message[]; toolsOnly: boolean }[] = [];
  items.forEach((message, index) => {
    const toolsOnly = !message.text.trim() && !message.attachments.length && !message.subagents?.length && message.tools.length > 0;
    const previous = rows.at(-1);
    if (toolsOnly && previous?.toolsOnly) previous.items.push(message);
    else rows.push({ start: index, items: [message], toolsOnly });
  });
  return <div className="transcript">{rows.map((row) => {
    const entries = row.items.map((message, index) => {
      const ordinal = row.start + index;
      return <MessageCard key={message.id} message={message} imageBase={imageBase} scope={scope}
        position={scope.positions[ordinal]} toolsExpanded={row.toolsOnly} jump={jump} controls={controls} loadTools={loadTools} {...controls?.(scope, ordinal)} />;
    });
    const reveal = jump?.location.branch.length === 0 && row.items.some((message) => message.id === jump.location.messageId)
      ? jump.request : undefined;
    return row.toolsOnly ? <Fold key={row.items[0].id} label="工具记录" className="tool-activity" reveal={reveal}
      count={row.items.reduce((count, message) => count + message.tools.length, 0)}>{entries}</Fold> : entries[0];
  })}</div>;
}
