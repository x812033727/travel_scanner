import { describe, expect, it } from "vitest";
import { adminDriveCopy, adminDriveText } from "./admin-drive-copy";

const LOCALES = ["zh-TW", "en", "ja", "ko", "zh-CN"];
const shape = (value: unknown, prefix = ""): string[] => (value && typeof value === "object"
  ? Object.entries(value).flatMap(([key, inner]) => shape(inner, `${prefix}${key}.`))
  : [`${prefix}${[...String(value).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(",")}`]);

describe("admin drive copy", () => {
  it("has the same keys and placeholders in every locale, and falls back to English", () => {
    const expected = shape(adminDriveCopy("en")).sort();
    for (const locale of LOCALES) expect(shape(adminDriveCopy(locale)).sort(), locale).toEqual(expected);
    expect(adminDriveCopy("fr")).toBe(adminDriveCopy("en"));
  });

  it("fills placeholders and leaves an unknown one as written", () => {
    expect(adminDriveText("{a} of {b}, {c}", { a: 1, b: "two" })).toBe("1 of two, {c}");
  });
});
