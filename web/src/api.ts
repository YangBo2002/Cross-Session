import { defaultLanguage, getLanguage, localizedLabel, t } from "./i18n.js";
import type { DiscoverResponse } from "../../src/model.js";

export type Index = DiscoverResponse & { canPublish: boolean };

const container = document.getElementById("root");
if (!container) throw new Error(t("缺少应用容器", "Missing app container"));
export const root = container;
export const basePath = root.dataset.basePath || "";

export function leaf(path: string): string { return path.split(/[/\\]/).filter(Boolean).at(-1) || path; }
export function errorText(error: unknown): string { return error instanceof Error ? localizedLabel(error.message) : t("请求失败", "Request failed"); }

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const url = new URL(basePath + path, location.origin);
  if (getLanguage() !== defaultLanguage) url.searchParams.set("lang", getLanguage());
  const response = await fetch(url, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || t("请求失败", "Request failed"));
  return result as T;
}

export function post<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
