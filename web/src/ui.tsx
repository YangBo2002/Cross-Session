import { switchLanguage, t, useLanguage } from "./i18n.js";
import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Asterisk, Box, CodeXml, Feather, Languages, PawPrint, SquareTerminal, X } from "lucide-react";
import { harnessNames } from "../../src/harness.js";
import type { Harness } from "../../src/harness.js";

const glyphs = { codex: SquareTerminal, "claude-code": Asterisk, hermes: Feather, zcode: CodeXml, dsh: Box, qwenpaw: PawPrint };

export function HarnessIcon({ harness }: { harness: Harness }) {
  const Icon = glyphs[harness];
  return <span className={"harness-icon harness-" + harness}><Icon size={16} /></span>;
}

export function Badge({ harness }: { harness: Harness }) {
  return <span className="badge"><HarnessIcon harness={harness} />{harnessNames[harness]}</span>;
}

export function Brand() {
  return <div className="brand"><img src={new URL("./mark.svg", import.meta.url).href} width="30" height="30" alt="" />Cross-Session</div>;
}

export function LanguageSwitch() {
  const lang = useLanguage();
  const text = t("Switch to English", "切换为中文");
  return <button type="button" className="button quiet language-switch" onClick={switchLanguage}
    aria-label={text} title={text} lang={lang === "zh" ? "en" : "zh-CN"}><Languages />{t("EN", "中文")}</button>;
}

export function Panel({ title, onClose, children, className = "" }: {
  title: string; onClose: () => void; children: ReactNode; className?: string;
}) {
  useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  function dismiss() {
    dialog.current?.close();
    onClose();
  }
  return <dialog ref={dialog} className={"panel " + className} aria-label={title}
    onCancel={(event) => { event.preventDefault(); dismiss(); }}>
    <header className="panel-heading">
      <h2>{title}</h2>
      <button className="button quiet panel-close" type="button" onClick={dismiss}><X /><span>{t("关闭", "Close")}</span></button>
    </header>
    <div className="panel-body">{children}</div>
  </dialog>;
}
