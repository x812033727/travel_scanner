import en from "./admin-drive-messages/en.json";
import ja from "./admin-drive-messages/ja.json";
import ko from "./admin-drive-messages/ko.json";
import zhCN from "./admin-drive-messages/zh-CN.json";
import zhTW from "./admin-drive-messages/zh-TW.json";

export type AdminDriveCopy = typeof en;
const catalogs: Record<string, AdminDriveCopy> = { en, ja, ko, "zh-TW": zhTW, "zh-CN": zhCN };

export function adminDriveCopy(locale: string): AdminDriveCopy {
  return catalogs[locale] ?? en;
}

export function adminDriveText(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}
