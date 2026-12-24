import { describe, expect, it } from "vitest";
import { videoScriptsCopy, videoScriptsText } from "./video-scripts-copy";

const LOCALES = ["zh-TW", "en", "ja", "ko", "zh-CN"];
const shape = (value: unknown, prefix = ""): string[] => (value && typeof value === "object"
  ? Object.entries(value).flatMap(([key, inner]) => shape(inner, `${prefix}${key}.`))
  : [`${prefix}${[...String(value).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(",")}`]);

describe("video scripts copy", () => {
  it("has the same keys and placeholders in every locale, and falls back to English", () => {
    const expected = shape(videoScriptsCopy("en")).sort();
    for (const locale of LOCALES) expect(shape(videoScriptsCopy(locale)).sort(), locale).toEqual(expected);
    expect(videoScriptsCopy("fr")).toBe(videoScriptsCopy("en"));
  });

  it("fills placeholders and leaves an unknown one as written", () => {
    expect(videoScriptsText("{a} of {b}, {c}", { a: 1, b: "two" })).toBe("1 of two, {c}");
  });
});
