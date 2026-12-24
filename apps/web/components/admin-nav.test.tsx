import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminBootstrap, AdminNavigationItem } from "@/lib/admin-operations";
import { AdminNav } from "./admin-nav";
import { AdminOperationsProvider } from "./admin-operations-provider";

function bootstrap(navigation: AdminNavigationItem[], overrides: Partial<AdminBootstrap> = {}): AdminBootstrap {
  return {
    user: { id: "admin", email: "admin@example.com" },
    admin_roles: ["viewer"],
    admin_capabilities: ["admin.access", "dashboard.read"],
    navigation,
    pending_counts: {},
    system_status: {},
    environment: "test",
    can_deploy: false,
    can_manage_database: false,
    ...overrides,
  };
}

function renderNav(value: AdminBootstrap, current = "dashboard") {
  return render(<AdminOperationsProvider bootstrap={value}><AdminNav current={current} /></AdminOperationsProvider>);
}

describe("AdminNav", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders only the destinations granted by backend navigation", () => {
    renderNav(bootstrap([
      { key: "dashboard", href: "/admin", group: "overview" },
      { key: "hotspots", href: "/admin/hotspots", group: "content" },
      { key: "users", href: "/admin/users", group: "operations" },
    ]));
    expect(screen.getByRole("img", { name: "Mokaair" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "營運總覽" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "景點" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "使用者" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "資料庫" })).toBeNull();
  });

  it("names destinations the inline copy predates from the message catalog", () => {
    renderNav(bootstrap([
      { key: "dashboard", href: "/admin", group: "overview" },
      { key: "guides", href: "/admin/guides", group: "content" },
      { key: "hotspots", href: "/admin/hotspots", group: "content" },
    ]), "guides");
    // The editor covers both content sections now, so its label names both.
    const link = screen.getByRole("link", { name: "旅遊情報與生活分享" });
    expect(link.getAttribute("href")).toBe("/admin/guides");
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("link", { name: "guides" })).toBeNull();
  });

  it("shows the news review badge with the shared navigation catalog", () => {
    renderNav(bootstrap([
      { key: "dashboard", href: "/admin", group: "overview" },
      { key: "news", href: "/admin/news", group: "content", badge_key: "news_review_pending" },
    ], { pending_counts: { news_review_pending: 7 } }), "news");
    const link = screen.getByRole("link", { name: /AI 自動新聞/ });
    expect(link.getAttribute("href")).toBe("/admin/news");
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(link.textContent).toContain("7");
  });

  it("marks the current destination and preserves backend labels", () => {
    renderNav(bootstrap([
      { key: "dashboard", href: "/admin", group: "overview" },
      { key: "system", label: "系統控制", href: "/admin/system-settings", group: "system" },
      { key: "providers", href: "/admin/settings", group: "system" },
    ]), "system");
    expect(screen.getByRole("link", { name: "系統控制" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "API 與供應商設定" })).toBeTruthy();
  });

  const stays: AdminNavigationItem[] = [
    { key: "dashboard", href: "/admin", group: "overview" },
    { key: "hotels", href: "/admin/hotels", group: "content", menu: "stays", badge_key: "hotels_pending" },
    { key: "travelServices", href: "/admin/travel-services", group: "content", menu: "stays", badge_count: 2 },
    { key: "partners", href: "/admin/partners", group: "content", menu: "stays" },
    { key: "catalogReview", href: "/admin/catalog-review", group: "content", hidden: true },
  ];

  it("shows the pages of one menu as one entry, with what waits on any of them", () => {
    renderNav(bootstrap(stays, { pending_counts: { hotels_pending: 3 } }), "partners");
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/admin", "/admin", "/admin/hotels"]);
    const entry = screen.getByRole("link", { name: /飯店與旅遊服務/ });
    // Lit for any page of the menu; "page" only where the entry is the address itself.
    expect(entry.getAttribute("aria-current")).toBe("true");
    expect(entry.className).toContain("admin-nav-link-active");
    expect(entry.textContent).toContain("5");
    // An allowed address that other pages link to is not an entry.
    expect(screen.queryByRole("link", { name: "AI 工作紀錄" })).toBeNull();
  });

  it("finds a menu by the name of a page in it", () => {
    renderNav(bootstrap(stays));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜尋頁面與操作" }), { target: { value: "合作夥伴" } });
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/admin", "/admin/hotels"]);
  });

  it("names a menu the reader sees one page of after that page", () => {
    renderNav(bootstrap(stays.slice(0, 2)), "hotels");
    const entry = screen.getByRole("link", { name: "飯店" });
    expect(entry.getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("link", { name: /飯店與旅遊服務/ })).toBeNull();
  });

  it("only reveals deployment center when backend navigation grants it", () => {
    const value = bootstrap([
      { key: "dashboard", href: "/admin", group: "overview" },
      { key: "deployments", href: "/admin/deployments", group: "system" },
    ], { can_deploy: true, admin_capabilities: ["admin.access", "deploy.read", "deploy.execute"] });
    renderNav(value, "deployments");
    const link = screen.getByRole("link", { name: "部署中心" });
    expect(link.getAttribute("href")).toBe("/admin/deployments");
    expect(link.getAttribute("aria-current")).toBe("page");
  });

  it("filters the authorized navigation without revealing hidden destinations", () => {
    renderNav(bootstrap([
      { key: "dashboard", href: "/admin", group: "overview" },
      { key: "hotspots", href: "/admin/hotspots", group: "content" },
      { key: "hotels", href: "/admin/hotels", group: "content" },
    ]));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜尋頁面與操作" }), { target: { value: "飯店" } });
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/admin", "/admin/hotels"]);
    expect(screen.queryByRole("link", { name: "景點" })).toBeNull();
  });

  it("restores focus after Escape closes the phone drawer", () => {
    renderNav(bootstrap([
      { key: "dashboard", href: "/admin", group: "overview" },
      { key: "hotspots", href: "/admin/hotspots", group: "content" },
    ]), "hotspots");
    const trigger = screen.getByRole("button", { name: "開啟營運選單" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).not.toBe(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });
});
