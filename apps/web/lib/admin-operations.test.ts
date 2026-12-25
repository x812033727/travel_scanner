import { describe, expect, it } from "vitest";
import {
  adminMenuPages, adminPageFor, adminSidebarEntries, canAccessAdminPath, fallbackAdminNavigation,
  normalizeAdminBootstrap,
} from "./admin-operations";

const payload = (navigation: { id: string; href: string; group?: string }[]) => normalizeAdminBootstrap({
  actor: { id: "actor", email: "admin@example.com", roles: ["viewer"], capabilities: ["admin.access", "dashboard.read"] },
  environment: "test", navigation, pending: {}, system: {},
})!;

describe("admin server navigation boundary", () => {
  it("normalizes backend label keys and keeps explicit allowlist decisions authoritative", () => {
    const normalized = normalizeAdminBootstrap({
      actor: { id: "actor", email: "db@example.com", roles: ["database_operator"], capabilities: ["admin.access", "database.read", "database.maintain", "deploy.execute"] },
      navigation: [
        { id: "travel_services", label_key: "travel_services", href: "/admin/travel-services", group: "content" },
        { id: "provider_settings", label_key: "provider_settings", href: "/admin/settings", group: "system" },
      ],
      pending: {}, system: {}, environment: "production", can_deploy: false, can_manage_database: false,
    })!;
    expect(normalized.navigation.map((item) => item.key)).toEqual(["travelServices", "providers"]);
    expect(normalized.can_deploy).toBe(false);
    expect(normalized.can_manage_database).toBe(false);
  });

  it("does not let a viewer deep-link into database operations", () => {
    const viewer = payload([{ id: "dashboard", href: "/admin", group: "overview" }]);
    expect(canAccessAdminPath(viewer, "/zh-TW/admin", "zh-TW")).toBe(true);
    expect(canAccessAdminPath(viewer, "/zh-TW/admin/database?tab=tables", "zh-TW")).toBe(false);
  });

  it("does not let support deep-link into content tools absent from server navigation", () => {
    const support = payload([
      { id: "dashboard", href: "/admin", group: "overview" },
      { id: "users", href: "/admin/users", group: "operations" },
    ]);
    expect(canAccessAdminPath(support, "/en/admin/users/member-id", "en")).toBe(true);
    expect(canAccessAdminPath(support, "/en/admin/hotspots", "en")).toBe(false);
  });

  it("opens the guides editor once the server navigation lists it", () => {
    // The API registry had no guides entry, the web fallback list is consulted only when the
    // server list is empty, and this check refuses anything outside the list -- so on the live
    // site /admin/guides was forbidden by URL and absent from the sidebar: nineteen topics,
    // zero articles. The registry now carries it; this pins the web half of that fix.
    const content = payload([
      { id: "dashboard", href: "/admin", group: "overview" },
      { id: "guides", href: "/admin/guides", group: "content" },
    ]);
    expect(content.navigation.map((item) => item.key)).toContain("guides");
    expect(canAccessAdminPath(content, "/zh-TW/admin/guides", "zh-TW")).toBe(true);
    expect(canAccessAdminPath(content, "/zh-TW/admin/hotspots", "zh-TW")).toBe(false);
  });
});

describe("admin menus", () => {
  it("makes one sidebar entry of the pages of a menu and keeps every page allowed", () => {
    const entries = adminSidebarEntries(fallbackAdminNavigation);
    expect(entries.map((entry) => entry.key)).toEqual([
      "dashboard", "guides", "news", "videos", "hotspots", "foods", "stays", "community",
      "users", "analytics", "usage", "siteContent", "settings", "database", "drive",
      "deployments", "audit", "aiAccounts",
    ]);
    const stays = entries.find((entry) => entry.key === "stays")!;
    // The entry opens the first page of its menu and sits in that page's group.
    expect([stays.href, stays.group, stays.pages.map((page) => page.href)]).toEqual([
      "/admin/hotels", "content", ["/admin/hotels", "/admin/travel-services", "/admin/partners"],
    ]);
    const owner = normalizeAdminBootstrap({
      actor: { id: "actor", email: "owner@example.com", roles: ["owner"], capabilities: ["*"] },
      navigation: [], pending: {}, system: {}, environment: "test", can_deploy: true,
    })!;
    for (const page of fallbackAdminNavigation) expect(canAccessAdminPath(owner, `/ja${page.href}`, "ja"), page.href).toBe(true);
  });

  it("reads menus and hidden pages from the API and ignores anything else in those fields", () => {
    const normalized = normalizeAdminBootstrap({
      actor: { id: "actor", email: "admin@example.com", roles: ["content"], capabilities: ["content.read"] },
      navigation: [
        { id: "hotels", label_key: "hotels", href: "/admin/hotels", group: "content", menu: "stays", hidden: false },
        { id: "partners", label_key: "partners", href: "/admin/partners", group: "content", menu: "stays" },
        { id: "catalog_review", label_key: "catalogReview", href: "/admin/catalog-review", group: "content", hidden: true },
        { id: "foods", label_key: "foods", href: "/admin/foods", group: "content", menu: 7, hidden: "yes" },
      ],
      pending: {}, system: {}, environment: "test",
    })!;
    expect(normalized.navigation.map((item) => [item.key, item.menu, item.hidden])).toEqual([
      ["hotels", "stays", undefined], ["partners", "stays", undefined],
      ["catalogReview", undefined, true], ["foods", undefined, undefined],
    ]);
    expect(adminSidebarEntries(normalized.navigation).map((entry) => [entry.key, entry.href])).toEqual([
      ["stays", "/admin/hotels"], ["foods", "/admin/foods"],
    ]);
    // Hidden from the sidebar is not forbidden: the address still opens.
    expect(canAccessAdminPath(normalized, "/zh-TW/admin/catalog-review?run=1", "zh-TW")).toBe(true);
  });

  it("gives a page the tabs of its menu, and none to a page alone in it", () => {
    const pages = fallbackAdminNavigation;
    expect(adminMenuPages(pages, "/admin/system-settings").map((page) => page.key)).toEqual(["providers", "system", "layout"]);
    expect(adminMenuPages(pages, "/admin/pet-friendly").map((page) => page.key)).toEqual(["community", "pets"]);
    expect(adminMenuPages(pages, "/admin/users/member-id")).toEqual([]);
    expect(adminMenuPages(pages, "/admin/catalog-review")).toEqual([]);
    expect(adminMenuPages(pages, "/admin")).toEqual([]);
    // A role that reads one page of a menu sees that page, under its own name and without tabs.
    const one = pages.filter((page) => page.key !== "pets");
    expect(adminMenuPages(one, "/admin/community")).toEqual([]);
    const alone = adminSidebarEntries(one).find((entry) => entry.href === "/admin/community");
    expect([alone?.key, alone?.menu]).toEqual(["community", undefined]);
    // An address is matched whole: /admin/settings does not own /admin/settings-x.
    expect(adminPageFor(pages, "/admin/settings-x")).toBeUndefined();
    expect(adminPageFor(pages, "/admin/settings/keys")?.key).toBe("providers");
  });
});
