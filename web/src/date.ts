const formatDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

export function date(value?: number): string {
  if (value === undefined || !Number.isFinite(new Date(value).getTime())) return "";
  return formatDate.format(value);
}
