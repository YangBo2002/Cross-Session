import { getLanguage, t } from "./i18n.js";

function dateFormats(locale: string) {
  return {
    dateTime: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
    clock: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    calendar: new Intl.DateTimeFormat(locale, { dateStyle: "long" }),
    month: new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" }),
  };
}
const formats = { zh: dateFormats("zh-CN"), en: dateFormats("en-US") };

export function date(value?: number): string {
  if (value === undefined || !Number.isFinite(new Date(value).getTime())) return "";
  return formats[getLanguage()].dateTime.format(value);
}

export function time(value: number): string {
  return formats[getLanguage()].clock.format(value);
}
export function day(value?: number): string {
  return value !== undefined && Number.isFinite(new Date(value).getTime()) ? formats[getLanguage()].calendar.format(value) : "";
}

export function sessionDay(value: number, today: Date): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return t("更早", "Earlier");
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (date >= midnight) return t("今天", "Today");
  midnight.setDate(midnight.getDate() - 1);
  if (date >= midnight) return t("昨天", "Yesterday");
  midnight.setDate(midnight.getDate() - 6);
  if (date >= midnight) return t("过去 7 天", "Previous 7 days");
  return getLanguage() === "en" ? formats.en.month.format(date) : date.getFullYear() + " 年 " + (date.getMonth() + 1) + " 月";
}

export function sessionTime(value: number, group: string): string {
  if (group === t("更早", "Earlier")) return "";
  if (group === t("今天", "Today") || group === t("昨天", "Yesterday")) return time(value);
  const date = new Date(value);
  return (date.getMonth() + 1) + "/" + date.getDate();
}
