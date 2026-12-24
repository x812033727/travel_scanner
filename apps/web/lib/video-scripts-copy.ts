import en from "./video-scripts-messages/en.json";
import ja from "./video-scripts-messages/ja.json";
import ko from "./video-scripts-messages/ko.json";
import zhCN from "./video-scripts-messages/zh-CN.json";
import zhTW from "./video-scripts-messages/zh-TW.json";

export type VideoScriptsCopy = typeof en;
const catalogs: Record<string, VideoScriptsCopy> = { en, ja, ko, "zh-TW": zhTW, "zh-CN": zhCN };

export function videoScriptsCopy(locale: string): VideoScriptsCopy {
  return catalogs[locale] ?? en;
}

export function videoScriptsText(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}
