import { NextRequest } from "next/server";
import { forwardWorkerReport } from "../../scripts/forward";

/**
 * The video worker asks here whether to read Google Drive for /admin/drive, and reports what it
 * read: the rule files and their change log, the index sheets, the nightly database dumps
 * (tools/video/drive-admin/sync.mjs → apps/api/app/drive_overview/admin_service.py).
 */
const UPSTREAM = "/api/v1/admin/drive/sync/worker";
// 600 rule files, 200 sheets and 20 kB of change log come to about 150 kB.
const MAX_BODY_BYTES = 512 * 1024;
const TOO_LARGE = { code: "drive_overview_too_large", detail: "the Drive report is too large" };

export async function GET(request: NextRequest) {
  return forwardWorkerReport(request, UPSTREAM, "GET", MAX_BODY_BYTES, TOO_LARGE);
}

export async function POST(request: NextRequest) {
  return forwardWorkerReport(request, UPSTREAM, "POST", MAX_BODY_BYTES, TOO_LARGE);
}
