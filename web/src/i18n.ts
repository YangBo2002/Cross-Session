import { translateError } from "../../src/language.js";
import { useSyncExternalStore } from "react";

type Language = "zh" | "en";
export const defaultLanguage = document.getElementById("root")?.dataset.language === "en" ? "en" : "zh";
const requested = new URLSearchParams(location.search).get("lang");
let language: Language = requested === "en" || requested === "zh" ? requested : defaultLanguage;
const listeners = new Set<() => void>();

function applyLanguage() {
  document.documentElement.lang = language === "en" ? "en" : "zh-CN";
}
applyLanguage();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const getLanguage = () => language;
export function useLanguage(): Language {
  return useSyncExternalStore(subscribe, getLanguage);
}

export function switchLanguage() {
  language = language === "zh" ? "en" : "zh";
  applyLanguage();
  // A reload should keep this tab's choice. Don't let another tab override it.
  const url = new URL(location.href);
  url.searchParams.set("lang", language);
  history.replaceState(history.state, "", url);
  listeners.forEach((notify) => notify());
}

export function t(zh: string, en: string): string { return language === "en" ? en : zh; }
export function plural(n: number, noun: string, multiple = noun + "s"): string {
  return n + " " + (n === 1 ? noun : multiple);
}

// Only used for generated labels and diagnostics, never on the transcript itself.
const labels: Record<string, string> = {
  "图片": "Image", "附件": "Attachment", "内嵌图片": "Embedded image", "未命名会话": "Untitled session",
  "工具调用": "Tool call", "子代理活动": "Subagent activity", "启动子代理": "Launch subagent", "子代理会话": "Subagent session",
};
export function localizedLabel(text: string): string {
  if (language === "zh") return text;
  if (Object.hasOwn(labels, text)) return labels[text];
  return translateError(text, language).replace(/^子代理 · /, "Subagent · ");
}
