import { lazy, memo, Suspense } from "react";
import type { Message, Session } from "../../src/model.js";
import type { Jump, LoadTools } from "./message-card.js";
import { t, useLanguage } from "./i18n.js";
import { choiceKey, contextIndices, locationOf, subagentsSelected } from "./selection.js";
import type { Choice, Scope } from "./selection.js";

export const loadTranscript = () => import("./message-card.js");
const MessageTranscript = lazy(loadTranscript);
const localImages = "/api/images/";

export const Transcript = memo(function Transcript({ items, session, selected, onSelect, onContext, onTools, onSubagents, jump, loadTools, imageBase = localImages }: {
  items: Message[]; session?: Session; selected?: Map<string, Choice>; imageBase?: string; jump?: Jump;
  loadTools?: LoadTools;
  onSelect?: (session: Session, scope: Scope, index: number, extend: boolean, checked: boolean) => void;
  onContext?: (session: Session, scope: Scope, indices: number[]) => void;
  onTools?: (key: string) => void;
  onSubagents?: (session: Session, scope: Scope, index: number, checked: boolean) => void;
}) {
  useLanguage();
  return <Suspense fallback={<p role="status">{t("正在加载消息…", "Loading messages…")}</p>}>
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
