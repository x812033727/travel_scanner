import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LearnIndex, groupSeriesByTopic } from "@/components/guides/learn-index";
import type { SeriesSummary } from "@/lib/guide-series";

vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={`/zh-TW${href}`} {...rest}>{children}</a>,
}));

afterEach(cleanup);

const one = (slug: string, topic: string | null, entries: number | null = 12): SeriesSummary => ({
  slug, section: "life", source: "api-series", topic, entries,
  hub: { kind: "life", slug: `${slug}-hub`, title: `${slug} 系列`, description: `${slug} 的說明` },
});
const labels = {
  jump: "跳到主題", lessons: (count: number) => `${count} 篇`, moreInTopic: (label: string) => `看「${label}」全部文章`,
  other: "其他系列", empty: "這個語言還沒有系列。",
};
const topicLabels = new Map([["ai-code", "AI 寫程式"], ["ai-chat", "AI 聊天"]]);

describe("groupSeriesByTopic", () => {
  it("keeps registry order, gathers a topic's series, and puts unfiled ones last", () => {
    const groups = groupSeriesByTopic(
      [one("claude-code", "ai-code"), one("loose", null), one("gemini", "ai-chat"), one("codex", "ai-code"), one("unknown", "not-a-topic")],
      topicLabels, "其他系列",
    );
    expect(groups.map((group) => [group.label, group.series.map((item) => item.slug)])).toEqual([
      ["AI 寫程式", ["claude-code", "codex"]],
      ["AI 聊天", ["gemini"]],
      ["其他系列", ["loose", "unknown"]],
    ]);
  });
});

describe("LearnIndex", () => {
  it("draws one section per topic with a card and one link per series", () => {
    const groups = groupSeriesByTopic([one("claude-code", "ai-code", 97), one("gemini", "ai-chat", null)], topicLabels, "其他系列");
    render(<LearnIndex groups={groups} labels={labels} />);
    const code = screen.getByRole("region", { name: "AI 寫程式" });
    expect(within(code).getByRole("link", { name: "claude-code 系列" }).getAttribute("href")).toBe("/zh-TW/life/claude-code-hub");
    expect(within(code).getByText("97 篇")).toBeTruthy();
    expect(within(code).getByRole("link", { name: "看「AI 寫程式」全部文章" }).getAttribute("href")).toBe("/zh-TW/life/topics/ai-code");
    // No count is drawn for a series the API could not count.
    expect(within(screen.getByRole("region", { name: "AI 聊天" })).queryByText(/篇$/)).toBeNull();
    const jump = screen.getByRole("navigation", { name: "跳到主題" });
    expect(within(jump).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["#learn-ai-code", "#learn-ai-chat"]);
  });

  it("says so when the language has no series, and draws no jump row for one group", () => {
    const { rerender } = render(<LearnIndex groups={[]} labels={labels} />);
    expect(screen.getByText("這個語言還沒有系列。")).toBeTruthy();
    rerender(<LearnIndex groups={groupSeriesByTopic([one("solo", "ai-code")], topicLabels, "其他系列")} labels={labels} />);
    expect(screen.queryByRole("navigation", { name: "跳到主題" })).toBeNull();
  });
});
