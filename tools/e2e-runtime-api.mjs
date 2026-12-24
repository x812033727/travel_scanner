import { createServer } from "node:http";
import { createHash } from "node:crypto";

const visibility = {
  hotspots_enabled: true,
  trips_enabled: true,
  alerts_enabled: true,
  flight_status_enabled: true,
  airline_fares_enabled: true,
  pricing_enabled: true,
  flight_search_enabled: true,
  videos_enabled: true,
  member_features_enabled: true,
};

const operationCosts = Object.fromEntries([
  "travel_search",
  "flexible_flight_search",
  "flight_hotel_search",
  "full_trip_search",
  "multi_city_search",
  "public_airline_fare_search",
  "back_to_back_fare_search",
  "live_back_to_back_fare_search",
  "flight_status_lookup",
  "ai_itinerary_generation",
  "ai_itinerary_refine",
  "itinerary_optimization",
  "price_reoptimization",
].map((operation) => [operation, 1]));

const usageCatalog = {
  trial_uses: 3,
  packages: [
    { code: "PACK_10", name: "輕量包", uses: 10, price_twd: 199, display_order: 10, is_featured: false, expires: false, purchasable: false },
    { code: "PACK_30", name: "常用包", uses: 30, price_twd: 499, display_order: 20, is_featured: true, expires: false, purchasable: false },
    { code: "PACK_100", name: "大量包", uses: 100, price_twd: 1299, display_order: 30, is_featured: false, expires: false, purchasable: false },
  ],
  operation_costs: operationCosts,
};

const fixtureNow = "2026-09-09T00:00:00Z";
const fixtureMemberId = "00000000-0000-4000-8000-000000000010";
const fixtureUser = {
  id: fixtureMemberId,
  email: "traveler@example.test",
  is_active: true,
  is_admin: false,
  effective_is_admin: false,
  admin_source: "none",
  is_self: false,
  can_adjust_usage: true,
  remaining_uses: 20,
  reserved_uses: 0,
  available_uses: 20,
  created_at: fixtureNow,
  updated_at: fixtureNow,
  status: "active",
  admin_roles: [],
  auth_methods: ["password"],
  email_verified: false,
  last_login_at: fixtureNow,
  erasure_status: "none",
};

function fixtureUserDetail() {
  return {
    ...fixtureUser,
    activity: { trips: 2, searches: 4, alerts: 1, community_posts: 0, community_comments: 0 },
    auth_identities: [],
    erasure: null,
    usage_history: [],
    admin_history: [],
  };
}

const adminCapabilities = {
  viewer: ["admin.access", "dashboard.read", "content.read", "community.read", "users.read", "analytics.read", "settings.read", "audit.read"],
  support: ["admin.access", "dashboard.read", "community.read", "community.manage", "users.read", "users.manage", "usage.manage", "audit.read"],
  content: ["admin.access", "dashboard.read", "content.read", "content.manage", "community.read", "audit.read"],
  operations: ["admin.access", "dashboard.read", "analytics.read", "settings.read", "settings.manage", "audit.read"],
  database_operator: ["admin.access", "dashboard.read", "database.read", "database.maintain", "audit.read"],
  deployer: ["admin.access", "dashboard.read", "deploy.read", "deploy.execute", "audit.read"],
};
adminCapabilities.owner = [...new Set(Object.values(adminCapabilities).flat()), "roles.manage"];

// The same rows, order, menus and groups as NAVIGATION_REGISTRY in the API.
const adminNavigation = [
  ["dashboard", "overview", "/admin", "dashboard.read"],
  ["guides", "content", "/admin/guides", "content.read"],
  ["news", "content", "/admin/news", "content.read", { badge_key: "news_review_pending" }],
  ["videos", "content", "/admin/videos", "content.read", { badge_key: "video_reviews_pending" }],
  ["hotspots", "content", "/admin/hotspots", "content.read", { badge_key: "hotspots_pending" }],
  ["foods", "content", "/admin/foods", "content.read", { badge_key: "foods_pending" }],
  ["hotels", "content", "/admin/hotels", "content.read", { badge_key: "hotels_pending", menu: "stays" }],
  ["travel_services", "content", "/admin/travel-services", "content.read", { menu: "stays" }],
  ["partners", "content", "/admin/partners", "content.read", { menu: "stays" }],
  ["catalog_review", "content", "/admin/catalog-review", "content.read", { hidden: true }],
  ["community", "community", "/admin/community", "community.read", { badge_key: "community_jobs_pending", menu: "community" }],
  ["pet_friendly", "community", "/admin/pet-friendly", "community.read", { menu: "community" }],
  ["users", "operations", "/admin/users", "users.read"],
  ["analytics", "operations", "/admin/analytics", "analytics.read"],
  ["usage_settings", "operations", "/admin/usage-settings", "settings.read"],
  ["ui_text", "operations", "/admin/ui-text", "settings.read", { menu: "siteContent" }],
  ["site_pages", "operations", "/admin/site-pages", "settings.read", { menu: "siteContent" }],
  ["provider_settings", "system", "/admin/settings", "settings.read", { menu: "settings" }],
  ["system_settings", "system", "/admin/system-settings", "settings.read", { menu: "settings" }],
  ["layout_settings", "system", "/admin/layout-settings", "settings.read", { menu: "settings" }],
  ["database", "system", "/admin/database", "database.read"],
  ["drive", "system", "/admin/drive", "content.read"],
  ["deployments", "system", "/admin/deployments", "deploy.read"],
  ["audit", "system", "/admin/audit", "audit.read"],
  ["ai_accounts", "system", "/admin/ai-accounts", "settings.read"],
].map(([id, group, href, capability, more]) => ({
  id, group, href, label_key: id, capability, ...more,
}));

function adminBootstrap(request) {
  const authorization = request.headers.authorization || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const role = token === "e2e-session" ? "owner" : token.startsWith("e2e-") ? token.slice(4) : "";
  const capabilities = adminCapabilities[role];
  if (!capabilities) return null;
  const capabilitySet = new Set(capabilities);
  // Exercise the second authorization gate instead of deriving these values from
  // RBAC alone: the isolated owner/database operator are on the database fixture
  // allowlist, while only the deployer fixture is on the deployment allowlist.
  const databaseAllowlist = new Set(["owner@example.test", "database_operator@example.test"]);
  const deploymentAllowlist = new Set(["deployer@example.test"]);
  const email = `${role}@example.test`;
  return {
    actor: {
      id: "00000000-0000-4000-8000-000000000001",
      email,
      roles: [role],
      capabilities,
    },
    environment: "e2e-isolated",
    navigation: adminNavigation.filter((item) => capabilitySet.has(item.capability)),
    pending: { users: 3, hotspots_pending: 2, foods_pending: 1, hotels_pending: 1, community_jobs_pending: 0, news_review_pending: 0, video_reviews_pending: 0 },
    system: {
      database: { status: "healthy", detail: "fixture schema current" },
      redis: { status: "healthy" },
      providers: { status: "degraded", detail: "fixture provider disabled" },
      background_jobs: { status: "healthy" },
      deployment: { status: "disabled", detail: "fixture agent disabled" },
      backup: { status: "disabled", detail: "fixture maintenance read-only" },
    },
    can_deploy: capabilitySet.has("deploy.execute") && deploymentAllowlist.has(email),
    can_manage_database: capabilitySet.has("database.maintain") && databaseAllowlist.has(email),
    generated_at: "2026-09-09T00:00:00Z",
  };
}

// Browser <a download> requests bypass Playwright route interception. Serve these
// synthetic bytes over HTTP so manual-upload cases exercise the real streaming BFF.
const manualUploadFiles = new Map([
  [2, "final"], [3, "thumbnail"], [5, "captions_zh_tw"], [6, "captions_zh-CN"],
  [7, "captions_en"], [8, "captions_ja"], [9, "captions_ko"],
].map(([value, role]) => [value.toString(16).padStart(2, "0").repeat(32), `Synthetic download fixture: ${role}\n`]));
const manualUploadFilePrefix = "/api/v1/admin/videos/manual-upload-fixture/files/";

// Fixed, synthetic Shorts data for admin-video-shorts.spec.ts. Keep API response shapes
// aligned with app/video_shorts/schemas.py; the browser exercises the real JSON/file BFFs.
const shortsNow = "2026-10-05T03:00:00Z";
const shortsId = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
// Both decode to 18x32 (9:16). One second of solid teal, no audio or external assets.
// Generated with ffmpeg's color=c=teal:s=18x32:r=30:d=1, libx264 baseline,
// yuv420p and +faststart; the PNG is one frame of the same color source.
const shortsPreview = Buffer.from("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", "base64");
const shortsCover = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABIAAAAgCAIAAACQHr+mAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAIUlEQVR4nGNkqKtjIB2wkKFnVNuotlFto9pGtY1qo5s2AHqCAXoBpr13AAAAAElFTkSuQmCC", "base64");
const shortsHash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const shortsFiles = new Map([
  [shortsHash(shortsPreview), { body: shortsPreview, type: "video/mp4" }],
  [shortsHash(shortsCover), { body: shortsCover, type: "image/png" }],
]);
const scriptEpisode = {
  path: "Synthetic Series/A-Category/A01/製作檔/synthetic-script-a01", series: "Synthetic Series", category: "A-Category", code: "A01", slug: "synthetic-script-a01",
  folder_url: "https://drive.google.com/drive/folders/synthetic-folder-id", modified_at: "2026-12-20T03:00:00Z", synced_at: "2026-12-24T03:00:00Z", files: 12, bytes: 3145728,
  has: ["script", "review"], parts: [{ name: "review", files: 1, bytes: 100 }],
  docs: [{ name: "script/script.md", bytes: 60, url: null }], site: null,
};
// /admin/drive: what the worker last read on Google Drive (apps/api/app/drive_overview/schemas.py).
const driveSync = { checked_at: "2026-12-24T03:00:00Z", status: "partial", error: null, requested_at: null, problems: [{ section: "sheets", message: "synthetic sheets problem" }] };
const driveBackup = {
  enabled: true, path: "AI/Backup", problem: null, uploaded: 12, backed_up: 10, unfinished: 2, overdue: 1,
  space: { free_bytes: 5 * 1024 ** 4, total_bytes: 10 * 1024 ** 4, at: "2026-12-24T02:00:00Z" },
};
const driveDatabase = {
  found: true, read_at: "2026-12-24T03:00:00Z", runs: 14, oldest_at: "2026-12-10T20:18:00Z", stale: false,
  newest: { name: "20261223T201910Z", at: "2026-12-23T20:19:10Z", files: 3, bytes: 52428800, folder_url: "https://drive.google.com/drive/folders/synthetic-dump-folder" },
};
const driveOverview = {
  sync: driveSync, backup: driveBackup, database: driveDatabase,
  rules: {
    found: true, read_at: "2026-12-24T03:00:00Z", changelog_url: "https://drive.google.com/file/d/synthetic-changelog/view",
    files: [
      { path: "CHANGELOG.md", folder: "", name: "CHANGELOG.md", bytes: 48410, modified_at: "2026-12-24T14:42:59Z", url: "https://drive.google.com/file/d/synthetic-changelog/view" },
      { path: "shared/SYNTHETIC-REVIEW-RULES.md", folder: "shared", name: "SYNTHETIC-REVIEW-RULES.md", bytes: 20480, modified_at: "2026-12-19T01:00:00Z", url: "https://drive.google.com/file/d/synthetic-rules/view" },
      { path: "common/synthetic-lexicon.json", folder: "common", name: "synthetic-lexicon.json", bytes: 900, modified_at: null, url: null },
    ],
    changelog: [
      { at: "2026-12-24T14:42:00Z", agent: "synthetic-agent", target: "common/synthetic-lexicon.json", sha: "f8605c37223c", note: "Synthetic change note" },
      { at: null, agent: null, target: null, sha: null, note: "Synthetic line written by hand" },
    ],
  },
  sheets: { found: true, read_at: "2026-12-22T03:00:00Z", files: [
    { name: "Synthetic index sheet", modified_at: "2026-12-22T06:49:57Z", url: "https://drive.google.com/open?id=synthetic-sheet" },
    { name: "Synthetic sheet without a link", modified_at: null, url: null },
  ] },
  scripts: { episodes: 1, checked_at: "2026-12-24T03:00:00Z" },
};
// The videos' own backup card (apps/web/components/admin-video-backup.tsx), with nothing uploaded.
const videoBackupSettings = {
  enabled: true, path: "AI/Backup", lock_path: null, lock_reported_at: null, problem: null, tiers: {}, folder_names: {}, default_folder_names: {},
  updated_at: null, test: { pending_id: null, requested_at: null, status: null, message: null, tested_at: null },
  space: driveBackup.space,
};
const videoBackupStatus = { enabled: true, path: "AI/Backup", uploaded: 0, counts: {}, all_backed_up: true, overdue_hours: 24, videos: [] };
const shortsProjects = ["making", "needs_you", "library", "slotted", "scheduled", "published", "missed", "dropped"].map((state, index) => ({
  slug: `synthetic-shorts-${state.replaceAll("_", "-")}`, title: `Synthetic Shorts ${state}`,
  stage: state === "making" ? "render" : "final", checklist: [], pending: state === "needs_you" ? 1 : 0,
  ready_to_upload: false, locales_decided_at: null, locales: {},
  format: "shorts", shorts_line: "lab", shorts_series: "daily", shorts_state: state,
  youtube_video_id: ["scheduled", "published", "dropped"].includes(state) ? `Fixture000${index}` : null,
  last_synced_at: shortsNow, publish_approved_at: state === "published" ? "2026-10-03T03:00:00Z" : null,
  slot_at: state === "slotted" ? "2026-10-05T11:30:00Z" : null,
  youtube_publish_at: state === "scheduled" ? "2026-10-07T11:30:00Z" : ["published", "dropped"].includes(state) ? "2026-10-03T03:00:00Z" : null,
  youtube_removed_at: state === "dropped" ? "2026-10-04T04:00:00Z" : null,
  dropped_at: state === "dropped" ? "2026-10-04T04:00:00Z" : null,
  dropped_note: state === "dropped" ? "Synthetic removed Short" : null,
}));
const shortsDetail = (project) => ({ ...project, reviews: [{
  id: shortsId(100 + shortsProjects.indexOf(project)), gate: "final", content_sha256: shortsHash(shortsPreview),
  summary: "Synthetic one-second portrait preview", status: project.pending ? "pending" : "approved",
  payload: { duration_seconds: 1, titles: [project.title, "Synthetic alternate title"],
    qa: { ok: true, kind: "shorts", final_sha256: shortsHash(shortsPreview), items: [{ id: "profile", ok: true, detail: "Synthetic portrait fixture" }] } },
  files: [
    { role: "preview", sha256: shortsHash(shortsPreview), size: shortsPreview.length, content_type: "video/mp4" },
    { role: "thumbnail", sha256: shortsHash(shortsCover), size: shortsCover.length, content_type: "image/png" },
  ], choice: null, note: null, created_at: shortsNow, decided_at: project.pending ? null : shortsNow,
}] });
const shortsSlot = (number, fields) => ({
  id: shortsId(number), starts_at: "2026-10-05T11:30:00Z", local_date: "2026-10-05", local_time: "19:30", phase: 1,
  line: null, series: null, topic_slug: null, project_slug: null, project_title: null, project_line: null,
  youtube_video_id: null, status: "open", locked_at: null, note: null, ...fields,
});
const shortsSlots = [
  shortsSlot(1, { status: "assigned", project_slug: "synthetic-shorts-slotted", project_title: "Synthetic Shorts slotted", project_line: "lab" }),
  shortsSlot(2, { starts_at: "2026-10-06T04:30:00Z", local_date: "2026-10-06", local_time: "12:30", status: "skipped" }),
  shortsSlot(3, { starts_at: "2026-10-06T11:30:00Z", local_date: "2026-10-06" }),
  shortsSlot(4, { starts_at: "2026-10-20T11:30:00Z", local_date: "2026-10-20", note: "Synthetic later slot" }),
];
const shortsBudget = {
  period_start: "2026-10-04T16:00:00Z", period_end: "2026-11-03T16:00:00Z", spent_ntd: 0.29, reserved_ntd: 0, unknown: 1,
  limit_ntd: 3000, soft_ntd: 2400, total_start: "2026-10-04T16:00:00Z", total_spent_ntd: 0.29, total_limit_ntd: 9000,
  paid_work_allowed: false, reason: "Synthetic unknown cost pauses paid work",
};
const shortsOverview = {
  autopublish: "off", autopublish_problem: null, consent_expires_at: null, paused_at: null, timezone: "Asia/Taipei",
  today: shortsSlots.slice(0, 1), tomorrow: shortsSlots.slice(1, 3), stock: { count: 1, days: 2, wanted_days: 5 },
  budget: shortsBudget, channel: { linked: true, title: "Synthetic Shorts channel", audited: false, problem: null },
  worker_seen_at: shortsNow, campaign: { start: "2026-10-05", last_day: "2027-01-02", slots: 4, published: 0, missed: 0 },
  needs: [
    { kind: "review", detail: "Synthetic review needs the owner", slug: "synthetic-shorts-needs-you", count: 1 },
    { kind: "budget", detail: shortsBudget.reason, count: 1 },
  ], needs_count: 2,
};
const shortsSettings = {
  enabled: false, lines: ["lab", "cut", "drama"], weekly_quota: { lab: 5, cut: 2, drama: 0 },
  daily_pattern: [{ days: 30, counts: [1] }, { days: 60, counts: [2, 1] }], slot_times: ["19:30", "12:30"], timezone: "Asia/Taipei",
  stock_days: 5, lock_hours: 24, upload_ahead_days: 10, max_per_day: 2, seconds_min: 25, seconds_max: 55,
  voice: { provider: "gemini", name: "Sulafat", style: null, model: null, rate: "+0%" }, locales: [], made_for_kids: false, auto_approve: true,
  budget_ntd_30d: 3000, budget_soft_ntd: 2400, budget_total_ntd: 9000,
  campaign_start: "2026-10-05", autopublish: false, paused_at: null, updated_at: shortsNow,
  consent: { state: "none", problem: null, granted_at: null, granted_by_user_id: null, expires_at: null, text_sha256: null, scope: null, offer: null },
};
const shortsMetrics = { items: ["published", "dropped"].map((state) => ({
  slug: `synthetic-shorts-${state}`, title: `Synthetic Shorts ${state}`, line: "lab", series: "daily",
  youtube_video_id: state === "published" ? "Fixture0005" : "Fixture0007",
  published_at: "2026-10-03T03:00:00Z", removed_at: state === "dropped" ? "2026-10-04T04:00:00Z" : null,
  snapshots: [{ period: "d1", source: "data_api", captured_at: "2026-10-04T03:00:00Z", views: 1234, likes: 17, comments: 3 }],
})) };
const shortsCosts = {
  items: [
    { id: shortsId(201), occurred_at: shortsNow, project_slug: "synthetic-shorts-library", category: "narration", amount: 0.01, currency: "USD", fx_rate: 29, amount_ntd: 0.29, status: "confirmed", source: "auto", units: { seconds: 1 }, note: "Synthetic narration", created_at: shortsNow },
    { id: shortsId(202), occurred_at: shortsNow, project_slug: null, category: "tool", amount: null, currency: "USD", fx_rate: null, amount_ntd: null, status: "unknown", source: "manual", units: null, note: "Synthetic unknown cost", created_at: shortsNow },
  ], budget: shortsBudget,
  periods: [{ start: shortsBudget.period_start, end: shortsBudget.period_end, spent_ntd: 0.29, reserved_ntd: 0, unknown: 1, lines: 2 }],
};

function shortsFile(request, response, file) {
  const { body, type } = file;
  response.setHeader("Content-Type", type);
  response.setHeader("Accept-Ranges", "bytes");
  response.setHeader("ETag", `"${shortsHash(body)}"`);
  let start = 0, end = body.length - 1;
  if (request.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
    if (match && (match[1] || match[2])) {
      start = match[1] ? Number(match[1]) : Math.max(0, body.length - Number(match[2]));
      end = match[1] && match[2] ? Math.min(Number(match[2]), end) : end;
    } else start = body.length;
    if (start > end || start >= body.length) {
      response.statusCode = 416;
      response.setHeader("Content-Range", `bytes */${body.length}`);
      response.end();
      return;
    }
    response.statusCode = 206;
    response.setHeader("Content-Range", `bytes ${start}-${end}/${body.length}`);
  }
  response.setHeader("Content-Length", end - start + 1);
  response.end(body.subarray(start, end + 1));
}

// Synthetic VPS uploader settings for admin-video-vps-settings.spec.ts, so the settings card's
// reads, saves and connection tests cross the real Next BFF. It answers the way
// apps/api/app/video_youtube/vps_settings.py does wherever the card can tell: the secret is
// write-only, unknown fields are a 422, a stale expected_updated_at is a 409, a save clears the
// last test, and a test answers 200 with its own verdict and a new revision. The background
// status and job count are never stored: like the API's model_copy(update=details), only the
// answer to a test that reached the service carries them, and every read or save says null.
// Each test names its own store (?fixture=) so the desktop and mobile projects never share a
// revision. Nothing is forwarded anywhere: no service, channel or secret here is real, and a
// connection test "reaches" only the channel below.
const vpsSettingsPath = "/api/v1/admin/video-youtube/vps/settings";
const vpsChannelPattern = /^UC[A-Za-z0-9_-]{22}$/;
const vpsReportedChannel = "UCSyntheticFixture000001";
const vpsFields = new Set(["expected_updated_at", "enabled", "url", "channel_id", "desktop_url", "secret"]);
const vpsStores = new Map();
const vpsStamp = (store) => new Date(Date.UTC(2026, 9, 5, 0, 0, ++store.revision)).toISOString().replace(".000Z", "Z");
const vpsView = (store) => ({
  enabled: store.enabled, url: store.url, channel_id: store.channel_id, desktop_url: store.desktop_url,
  secret_set: Boolean(store.secret),
  configured: Boolean(store.url && vpsChannelPattern.test(store.channel_id) && store.secret),
  source: store.updated_at ? "database" : "none", updated_at: store.updated_at,
  last_test_status: store.last_test_status, last_test_message: store.last_test_message, last_tested_at: store.last_tested_at,
  browser_status: null, active_jobs: null,
});

function vpsRefuse(response, status, code, detail) {
  response.statusCode = status;
  response.end(JSON.stringify({ status, code, detail }));
}

function vpsSave(store, response, text) {
  let payload;
  try { payload = JSON.parse(text); } catch { payload = null; }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !("expected_updated_at" in payload)
    || Object.keys(payload).some((key) => !vpsFields.has(key))) {
    return vpsRefuse(response, 422, "validation_error", "Synthetic fixture: unexpected settings fields");
  }
  if (payload.expected_updated_at !== store.updated_at) {
    return vpsRefuse(response, 409, "vps_settings_conflict", "設定已被其他管理員更新，請重新載入後再儲存");
  }
  const next = { ...store };
  for (const field of ["url", "channel_id", "desktop_url"]) {
    if (field in payload) next[field] = String(payload[field] ?? "").trim();
  }
  if (typeof payload.enabled === "boolean") next.enabled = payload.enabled;
  next.url = next.url.replace(/\/+$/, "");
  if (next.channel_id && !vpsChannelPattern.test(next.channel_id)) {
    return vpsRefuse(response, 422, "vps_channel_invalid", "請填入有效的 YouTube 頻道 ID");
  }
  const supplied = typeof payload.secret === "string" ? payload.secret.trim() : "";
  if (supplied && (supplied.length < 32 || supplied.length > 2048 || /\s/.test(supplied))) {
    return vpsRefuse(response, 422, "vps_secret_invalid", "服務密鑰須為 32 至 2048 個非空白字元");
  }
  if (next.url !== store.url && store.secret && !supplied) {
    return vpsRefuse(response, 422, "vps_secret_required", "更換服務網址時，請重新填入該服務的密鑰");
  }
  Object.assign(store, next, {
    secret: supplied || store.secret,
    last_test_status: null, last_test_message: null, last_tested_at: null,
  });
  store.updated_at = vpsStamp(store);
  response.end(JSON.stringify(vpsView(store)));
}

function serveVpsSettingsFixture(request, response, url) {
  const test = url.pathname === `${vpsSettingsPath}/test`;
  const key = url.searchParams.get("fixture");
  if ((url.pathname !== vpsSettingsPath && !test) || !key) return false;
  if (!vpsStores.has(key)) {
    vpsStores.set(key, {
      revision: 0, enabled: false, url: "", channel_id: "", desktop_url: "", secret: "", updated_at: null,
      last_test_status: null, last_test_message: null, last_tested_at: null,
    });
  }
  const store = vpsStores.get(key);
  if (request.method === "GET" && !test) {
    response.end(JSON.stringify(vpsView(store)));
  } else if (request.method === "POST" && test) {
    const configured = store.enabled && vpsView(store).configured;
    const reached = configured && store.channel_id === vpsReportedChannel;
    Object.assign(store, {
      last_test_status: reached ? "success" : "failed",
      last_test_message: !configured ? "請先啟用並儲存 VPS 上傳服務設定"
        : reached ? "服務連線成功且頻道設定相符；Google 登入請到遠端桌面確認" : "VPS 設定的頻道與網站不同，請先核對",
    });
    store.last_tested_at = store.updated_at = vpsStamp(store);
    response.end(JSON.stringify({ ...vpsView(store), ...(reached ? { browser_status: "idle", active_jobs: 0 } : {}) }));
  } else if (request.method === "PUT" && !test) {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => vpsSave(store, response, Buffer.concat(chunks).toString("utf8")));
  } else {
    vpsRefuse(response, 405, "method_not_allowed", "Synthetic fixture: method not allowed");
  }
  return true;
}

function serveShortsFixture(request, response, url) {
  if (request.method === "POST" && url.pathname === "/api/v1/admin/drive/sync") {
    response.end(JSON.stringify({ ...driveSync, requested_at: "2026-12-24T04:00:00Z" }));
    return true;
  }
  if (request.method !== "GET") return false;
  const path = url.pathname;
  let body;
  if (path === "/api/v1/admin/video-shorts/overview") body = shortsOverview;
  else if (path === "/api/v1/admin/video-shorts/settings") body = shortsSettings;
  else if (path === "/api/v1/admin/video-shorts/metrics") body = shortsMetrics;
  else if (path === "/api/v1/admin/video-shorts/costs") body = shortsCosts;
  else if (path === "/api/v1/admin/video-shorts/slots") body = {
    timezone: "Asia/Taipei", slots: shortsSlots.filter((slot) =>
      (!url.searchParams.get("from") || slot.local_date >= url.searchParams.get("from")) &&
      (!url.searchParams.get("to") || slot.local_date <= url.searchParams.get("to"))),
  };
  else if (path === "/api/v1/admin/video-shorts/uploads") body = { ahead_days: 10, items: [{
    slug: "synthetic-shorts-slotted", title: "Synthetic Shorts slotted", line: "lab", slot_at: shortsSlots[0].starts_at,
    file_name: "mokaair-short-synthetic-shorts-slotted.mp4", size: shortsPreview.length, seconds: 1,
  }] };
  else if (path === "/api/v1/admin/videos") body = url.searchParams.get("shorts") === "exclude" ? [] : shortsProjects;
  else if (path === "/api/v1/admin/videos/browse") {
    // The catalog lists the Shorts only under their own shelf, and counts them beside the long videos.
    const items = url.searchParams.get("shelf") === "shorts" ? shortsProjects : [];
    body = { items, total: items.length, page: 1, pages: items.length ? 1 : 0, facets: {
      category: [], state: [], shelf: [{ code: "shorts", count: shortsProjects.length }], series: [], topic: [],
    } };
  }
  else if (path === "/api/v1/admin/video-scripts") {
    // The scripts tab: one episode folder as the worker would have listed it on Google Drive.
    const series = url.searchParams.get("series");
    const items = !series || series === scriptEpisode.series ? [scriptEpisode] : [];
    body = {
      sync: { checked_at: "2026-12-24T03:00:00Z", synced_at: "2026-12-24T03:00:00Z", status: "updated", error: null, requested_at: null, listed: [{ series: scriptEpisode.series, episodes: 1, found: true }], remaining: 0, episodes: 1 },
      series: [{ name: scriptEpisode.series, count: 1 }], categories: series ? [{ name: scriptEpisode.category, count: items.length }] : [],
      items, total: items.length, page: 1, page_size: 25,
    };
  }
  else if (path === "/api/v1/admin/drive") body = driveOverview;
  else if (path === "/api/v1/admin/drive/summary") body = { sync: driveSync, backup: driveBackup, database: driveDatabase };
  else if (path === "/api/v1/admin/video-backup/settings") body = videoBackupSettings;
  else if (path === "/api/v1/admin/video-backup/status") body = videoBackupStatus;
  else if (path === "/api/v1/admin/video-scripts/document") {
    if (url.searchParams.get("path") !== scriptEpisode.path) return false;
    body = { path: scriptEpisode.path, name: url.searchParams.get("name"), text: "# Synthetic script\n\nA line of the finished script." };
  }
  else if (path.startsWith("/api/v1/admin/videos/synthetic-shorts-")) {
    const [, slug, hash] = /^\/api\/v1\/admin\/videos\/([^/]+)(?:\/files\/([a-f0-9]{64}))?$/.exec(path) ?? [];
    const project = shortsProjects.find((item) => item.slug === slug);
    if (!project || (hash && !shortsFiles.has(hash))) return false;
    if (hash) { shortsFile(request, response, shortsFiles.get(hash)); return true; }
    body = shortsDetail(project);
  }
  // The tutorials tab reads the owner's article-video queue on load; an empty queue renders nothing.
  else if (path === "/api/v1/admin/video-automation/slides-requests") body = { requests: [] };
  else if (path === "/api/v1/admin/video-automation/settings") body = {
    voice_options: { gemini: ["Sulafat", "Kore"], gemini_models: ["gemini-3.8-flash-tts"], azure: [] }, locales: [], locale_parts: {},
  };
  else if (path === "/api/v1/admin/video-youtube") body = {
    configured: true, linked: true, audited: false, channel_id: "synthetic-channel", channel_title: "Synthetic Shorts channel",
    client_id: null, client_secret_set: false, redirect_uri: "", scope: "", channel_url: null, linked_at: null, verified_at: null, problem: null,
  };
  else return false;
  response.end(JSON.stringify(body));
  return true;
}

const server = createServer((request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Type", "application/json");
  if (request.method === "GET" && request.url?.startsWith(manualUploadFilePrefix)) {
    const body = manualUploadFiles.get(request.url.slice(manualUploadFilePrefix.length));
    if (!body) {
      response.statusCode = 404;
      response.end(JSON.stringify({ detail: "Unknown synthetic file" }));
      return;
    }
    response.setHeader("Content-Type", "application/octet-stream");
    response.setHeader("Content-Length", Buffer.byteLength(body));
    response.end(body);
    return;
  }
  // Match the default production switch explicitly; homepage SSR tests must not
  // accidentally rely on an unimplemented endpoint returning 404.
  if (request.method === "GET" && request.url === "/api/v1/discovery/status") {
    response.end(JSON.stringify({ enabled: false }));
    return;
  }
  if (request.method === "GET" && request.url === "/api/v1/runtime/site-visibility") {
    response.end(JSON.stringify(visibility));
    return;
  }
  // Synthetic guide translations for the runtime sitemap only; the article pages are not served
  // here. The notice is published without English and the how-to in English alone, so
  // e2e/seo.spec.ts can check <lastmod> and each article's own hreflang set in the real XML.
  // The lifestyle article proves a `life` row lands under /life/, not /guides/life/.
  // The web reads one child sitemap at a time (`?section=&locale=`, paged by `cursor`) and the
  // index reads `/summary`; both come from this one row list so they cannot disagree.
  if (request.method === "GET" && request.url?.startsWith("/api/v1/guides/sitemap")) {
    const sitemapRows = [
      { kind: "intel", slug: "synthetic-fare-notice", locale: "zh-TW", published_at: "2026-09-08T09:30:00Z", locales: ["ja", "zh-TW"] },
      { kind: "intel", slug: "synthetic-fare-notice", locale: "ja", published_at: "2026-09-07T01:00:00Z", locales: ["ja", "zh-TW"] },
      { kind: "howto", slug: "synthetic-airport-transfer", locale: "en", published_at: "2026-09-01T00:00:00Z", locales: ["en"] },
      { kind: "life", slug: "synthetic-ai-notes", locale: "zh-TW", published_at: "2026-09-05T08:00:00Z", locales: ["zh-TW"] },
    ];
    const sitemapUrl = new URL(request.url, "http://127.0.0.1:8000");
    if (sitemapUrl.pathname === "/api/v1/guides/sitemap/summary") {
      const counts = new Map();
      for (const row of sitemapRows) {
        const key = `${row.kind}:${row.locale}`;
        counts.set(key, { kind: row.kind, locale: row.locale, count: (counts.get(key)?.count ?? 0) + 1 });
      }
      response.end(JSON.stringify({ counts: [...counts.values()] }));
      return;
    }
    const section = sitemapUrl.searchParams.get("section");
    const locale = sitemapUrl.searchParams.get("locale");
    const sectionOf = (kind) => (kind === "life" ? "life" : "travel");
    const entries = sitemapRows.filter((row) =>
      (!section || sectionOf(row.kind) === section) && (!locale || row.locale === locale));
    response.end(JSON.stringify({ entries, next_cursor: null }));
    return;
  }
  // The listing behind the section hubs, published exactly where /guides/sitemap above says
  // those articles exist. A hub's robots rule and the sitemap's hub filter read these two
  // endpoints separately, so a language must not look empty to one and full to the other.
  if (request.method === "GET" && request.url?.startsWith("/api/v1/guides?")) {
    const parameters = new URL(request.url, "http://127.0.0.1:8000").searchParams;
    const kind = parameters.get("kind") === "life" ? "life"
      : parameters.get("kind") === "howto" ? "howto" : "intel";
    const publishedIn = { intel: ["zh-TW", "ja"], howto: ["en"], life: ["zh-TW"] };
    const published = publishedIn[kind].includes(parameters.get("locale"))
      ? [{
          slug: `synthetic-${kind}-listing`, kind,
          title: `Synthetic ${kind} listing`, description: "Synthetic fixture summary",
          published_at: "2026-09-08T09:30:00Z", valid_until: null, featured: false,
          destination_id: "tokyo", destination_label: "Tokyo", topics: [],
        }]
      : [];
    response.end(JSON.stringify({ articles: published, next_cursor: null }));
    return;
  }
  if (request.method === "GET" && request.url === "/api/v1/auth/registration-status") {
    response.end(JSON.stringify({ registration_enabled: true }));
    return;
  }
  if (request.method === "GET" && request.url?.startsWith("/api/v1/usage-catalog")) {
    response.end(JSON.stringify(usageCatalog));
    return;
  }
  if (request.method === "GET" && request.url === "/api/v1/admin/bootstrap") {
    const bootstrap = adminBootstrap(request);
    if (!bootstrap) {
      response.statusCode = 401;
      response.end(JSON.stringify({ code: "invalid_session", detail: "Isolated administrator session required" }));
      return;
    }
    response.end(JSON.stringify(bootstrap));
    return;
  }
  const requestUrl = new URL(request.url || "/", "http://127.0.0.1:8000");
  if (serveShortsFixture(request, response, requestUrl)) return;
  if (serveVpsSettingsFixture(request, response, requestUrl)) return;
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/community/status") {
    response.end(JSON.stringify({ enabled: false, posting_enabled: false, comments_enabled: false,
      messaging_enabled: false, translation_enabled: false, pet_reports_enabled: false }));
    return;
  }
  // Signed-in layouts ask for saved items even on an administrator page.
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/saved-items") {
    response.end(JSON.stringify({ items: [] }));
    return;
  }
  // The public video library: one synthetic long video and one Short, linked to no article.
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/videos") {
    const all = [
      { slug: "fixture-long", title: "Synthetic tutorial video", youtube_video_id: "aaaaaaaaaaa", category: "tutorial", kind: "long", source_guide: null, source_guide_kind: null, published_at: fixtureNow },
      { slug: "fixture-short", title: "Synthetic Short", youtube_video_id: "bbbbbbbbbbb", category: "explainer", kind: "shorts", source_guide: null, source_guide_kind: null, published_at: fixtureNow },
    ];
    const kind = requestUrl.searchParams.get("kind");
    const guide = requestUrl.searchParams.get("guide");
    const videos = guide ? [] : all.filter((item) => !kind || item.kind === kind);
    response.end(JSON.stringify({ videos, next_cursor: null, categories: ["tutorial", "explainer"] }));
    return;
  }
  // Clearly synthetic SSR fixtures: never a production policy or owner identity.
  if (request.method === "GET" && requestUrl.pathname.startsWith("/api/v1/site-pages/")) {
    const slug = requestUrl.pathname.split("/").at(-1);
    const locale = requestUrl.searchParams.get("locale") || "en";
    if (slug === "about") { response.statusCode = 503; response.end(JSON.stringify({ detail: "Fixture unavailable" })); return; }
    const unpublished = slug === "terms";
    response.end(JSON.stringify({ slug, locale, status: unpublished ? "unpublished" : "published", document: unpublished ? null : {
      title: `Synthetic ${slug} (${locale})`, description: `Synthetic published summary (${locale})`,
      version: 2, published_at: fixtureNow, effective_date: "2026-09-09",
      requirements: { operator: "Synthetic fixture operator", location: "Not a real location", contact: "fixture@example.test", retention: "Fixture only", legal: "Fixture only" },
      blocks: [{ type: "paragraph", text: `Synthetic public content (${locale}). Not a real policy.` }],
    } })); return;
  }
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/auth/me") {
    response.end(JSON.stringify({
      id: "00000000-0000-4000-8000-000000000001",
      email: "owner@example.test",
      is_admin: true,
      admin_roles: ["owner"],
      admin_capabilities: adminCapabilities.owner,
      preferred_locale: "zh-TW",
      can_deploy: false,
    }));
    return;
  }
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/analytics/config") {
    response.end(JSON.stringify({ first_party_enabled: false, ga4_enabled: false }));
    return;
  }
  // Advertising off, like production and like the default. Unknown paths answer 404, and a
  // 404 here would fail `admin-operations` (it counts this site's 4xx responses) and
  // `korea-dual-maps` (it counts console errors). The specs that assert zero external
  // requests depend on this staying "off"; `guides-adsense.spec.ts` turns it on per test.
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/ads/config") {
    response.end(JSON.stringify({ enabled: false, publisher_id: null, slot_id: null, cmp_enabled: false }));
    return;
  }
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/guides/trending") {
    response.end(JSON.stringify({ articles: [], next_cursor: null }));
    return;
  }
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/guides/series") {
    response.end(JSON.stringify({ series: [] }));
    return;
  }
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/admin/dashboard") {
    response.end(JSON.stringify({
      counts: {
        users_total: 3, hotspots_total: 10, hotspots_pending: 2,
        foods_total: 4, foods_pending: 1, hotels_total: 3, hotels_pending: 1,
        community_jobs_pending: 0, providers_unhealthy: 1,
      },
      can_deploy: false,
    }));
    return;
  }
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/admin/users") {
    response.end(JSON.stringify({
      items: [fixtureUser], page: 1, limit: 20, total: 1, pages: 1,
      stats: { total: 1, active: 1, administrators: 0, available_uses: 20, suspended: 0, erasure_pending: 0 },
    }));
    return;
  }
  if (request.method === "GET" && requestUrl.pathname === `/api/v1/admin/users/${fixtureMemberId}`) {
    response.end(JSON.stringify(fixtureUserDetail()));
    return;
  }
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/admin/audit") {
    response.end(JSON.stringify({
      items: [{
        id: "00000000-0000-4000-8000-000000000020",
        actor_user_id: null,
        actor_email: "owner@example.test",
        action: "user.sessions_revoked",
        target: `user:${fixtureMemberId}`,
        result: "succeeded",
        metadata: { reason: "fixture review" },
        created_at: fixtureNow,
      }],
      total: 1, page: 1, limit: 20, pages: 1,
    }));
    return;
  }
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/admin/database/overview") {
    response.end(JSON.stringify({
      status: "ok",
      checked_at: fixtureNow,
      postgres: {
        version: "PostgreSQL 17",
        database_size_bytes: 1048576,
        connections: { active: 1, idle: 2, waiting: 0, maximum: 100 },
        long_transactions: 0,
        lock_waits: 0,
        cache_hit_ratio: 99.25,
      },
      schema_info: {
        current_revision: "0068_admin_operations_center",
        expected_revision: "0068_admin_operations_center",
        is_current: true,
      },
      agent: { connected: true, available: true, release_sha: "fixture-release", checks: [], active_job: null },
      active_operation: null,
      last_backup: null,
      maintenance_enabled: true,
      retention_count: 7,
    }));
    return;
  }
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/admin/database/tables") {
    response.end(JSON.stringify({ items: [{
      name: "users", estimated_rows: 3, data_bytes: 16384, index_bytes: 8192,
      total_bytes: 24576, dead_rows: 0, last_analyze: fixtureNow,
    }] }));
    return;
  }
  if (request.method === "GET" && requestUrl.pathname === "/api/v1/admin/database/backups") {
    response.end(JSON.stringify({ items: [] }));
    return;
  }
  // No administrator overrides in e2e: the loader would fail open on a 404 anyway, but a
  // real empty payload keeps the run free of "could not reach the API" noise.
  if (request.method === "GET" && request.url?.startsWith("/api/v1/runtime/ui-text")) {
    response.end(JSON.stringify({ locale: "zh-TW", version: "e2e", entries: {} }));
    return;
  }
  response.statusCode = 404;
  response.end(JSON.stringify({ detail: "not found" }));
});

server.listen(Number(process.env.E2E_API_PORT || 8000), "127.0.0.1");

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
