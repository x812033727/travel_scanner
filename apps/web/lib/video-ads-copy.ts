import en from "./video-ads-messages/en.json";
import ja from "./video-ads-messages/ja.json";
import ko from "./video-ads-messages/ko.json";
import zhCN from "./video-ads-messages/zh-CN.json";
import zhTW from "./video-ads-messages/zh-TW.json";

// Kept outside messages/<locale>/admin.json for the same reason as lib/runpod-copy.ts:
// admin.json files are SHA-256 bound to docs/videos/long-form/review.json.
export type VideoAdsCopy = typeof en;

const catalogs: Record<string, VideoAdsCopy> = {
  en,
  ja,
  ko,
  "zh-TW": zhTW,
  "zh-CN": zhCN,
};

export function videoAdsCopy(locale: string): VideoAdsCopy {
  return catalogs[locale] ?? en;
}
