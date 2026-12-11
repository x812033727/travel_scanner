import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ContentBlocks } from "@/components/content-blocks";
import { isRichContentBlock, isRichContentBlockList, type RichContentBlock } from "@/lib/content-blocks";
import { readingMinutes } from "@/lib/guides";
import { siteUrl } from "@/lib/seo";
import { bodyVideos, howTo } from "@/lib/structured-data";

afterEach(cleanup);

const labels = { imageCredit: "圖片：", tip: "小提醒", warning: "注意", info: "補充", step: "步驟", pros: "優點", cons: "缺點", playVideo: "播放影片" };

const body: RichContentBlock[] = [
  { type: "heading", level: 2, text: "安裝" },
  { type: "step", title: "下載安裝檔", text: "到官方網站下載。" },
  { type: "image", src: "/guides/demo/step-01.webp", alt: "下載頁", width: 1600, height: 900 },
  { type: "step", title: "執行安裝" },
  { type: "paragraph", text: "一路按下一步。" },
  { type: "heading", level: 2, text: "設定" },
  { type: "step", title: "登入帳號" },
];

describe("step, pros and cons, and video blocks", () => {
  it("numbers steps from one after each heading", () => {
    const { container } = render(<ContentBlocks labels={labels} blocks={body} />);
    expect([...container.querySelectorAll("[data-step]")].map((node) => node.getAttribute("data-step"))).toEqual(["1", "2", "1"]);
    expect(screen.getByRole("heading", { level: 3, name: /^步驟 2:\s*執行安裝$/ })).toBeTruthy();
    expect(screen.getByText("到官方網站下載。")).toBeTruthy();
  });

  it("draws what speaks for and against side by side under their own headings", () => {
    const { container } = render(<ContentBlocks labels={labels} blocks={[
      { type: "pros_cons", title: "免費版", pros: ["不用錢", "不用信用卡"], cons: ["每天有上限"] },
    ]} />);
    const pros = container.querySelector('[data-side="pros"]')!;
    const cons = container.querySelector('[data-side="cons"]')!;
    expect(pros.textContent).toContain("優點");
    expect(pros.querySelectorAll("li")).toHaveLength(2);
    expect(cons.textContent).toContain("每天有上限");
    expect(screen.getByRole("heading", { level: 3, name: "免費版" })).toBeTruthy();
  });

  it("loads the player only after the reader presses play", () => {
    const { container } = render(<ContentBlocks labels={labels} blocks={[
      { type: "video", video_id: "dQw4w9WgXcQ", title: "三分鐘看懂", caption: "" },
    ]} />);
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector("img")!.getAttribute("src")).toBe("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
    fireEvent.click(screen.getByRole("button", { name: "播放影片: 三分鐘看懂" }));
    const frame = container.querySelector("iframe")!;
    expect(frame.getAttribute("src")).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0");
    expect(frame.getAttribute("title")).toBe("三分鐘看懂");
  });

  it("accepts the new blocks from the wire and refuses malformed ones", () => {
    expect(isRichContentBlockList(body)).toBe(true);
    expect(isRichContentBlock({ type: "pros_cons", pros: ["a"], cons: ["b"] })).toBe(true);
    expect(isRichContentBlock({ type: "video", video_id: "dQw4w9WgXcQ", title: "t", published: "2026-12-01" })).toBe(true);
    for (const bad of [
      { type: "step", title: " " },
      { type: "step", text: "no title" },
      { type: "pros_cons", pros: [], cons: ["b"] },
      { type: "pros_cons", pros: ["a"] },
      { type: "video", video_id: "https://youtu.be/dQw4w9WgXcQ", title: "t" },
      { type: "video", video_id: "dQw4w9WgXcQ" },
    ]) expect(isRichContentBlock(bad), JSON.stringify(bad)).toBe(false);
  });

  it("counts step and pros-and-cons text toward the reading time", () => {
    const long = "字".repeat(1200);
    const base = { title: "t", description: "d", sources: [] };
    const without = readingMinutes({ ...base, blocks: [{ type: "paragraph", text: "短" }] });
    expect(readingMinutes({ ...base, blocks: [{ type: "step", title: "做", text: long }] })).toBeGreaterThan(without);
    expect(readingMinutes({ ...base, blocks: [{ type: "pros_cons", pros: [long], cons: ["x"] }] })).toBeGreaterThan(without);
  });
});

describe("howTo and bodyVideos", () => {
  it("writes one HowToStep per step with the text and first picture that follow it", () => {
    const data = JSON.parse(JSON.stringify(howTo("zh-TW", { path: "/life/demo", title: "怎麼裝", description: "三步", blocks: body })));
    expect(data["@type"]).toBe("HowTo");
    expect(data["@id"]).toBe(`${siteUrl}/zh-TW/life/demo#howto`);
    expect(data.step).toEqual([
      { "@type": "HowToStep", position: 1, name: "下載安裝檔", text: "到官方網站下載。", image: `${siteUrl}/guides/demo/step-01.webp` },
      { "@type": "HowToStep", position: 2, name: "執行安裝", text: "一路按下一步。" },
      { "@type": "HowToStep", position: 3, name: "登入帳號", text: "登入帳號" },
    ]);
  });

  it("writes nothing for an article with fewer than two steps", () => {
    expect(howTo("en", { path: "/life/x", title: "t", description: "d", blocks: [{ type: "step", title: "Only one" }] })).toBeNull();
    expect(howTo("en", { path: "/life/x", title: "t", description: "d", blocks: [{ type: "paragraph", text: "p" }] })).toBeNull();
  });

  it("lists only the videos that say when they went up", () => {
    expect(bodyVideos([
      { type: "video", video_id: "dQw4w9WgXcQ", title: "有日期", caption: "說明", published: "2026-12-01" },
      { type: "video", video_id: "aaaaaaaaaaa", title: "沒日期" },
      { type: "paragraph", text: "p" },
    ])).toEqual([{ youtubeVideoId: "dQw4w9WgXcQ", title: "有日期", publishedAt: "2026-12-01", description: "說明" }]);
  });
});
