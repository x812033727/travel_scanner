import { NextRequest } from "next/server";
import { EPISODE_MAX_BODY_BYTES, forwardScriptSync } from "../../forward";

// One episode folder, as the worker listed it on Google Drive.
export async function POST(request: NextRequest) {
  return forwardScriptSync(request, "/episode", "POST", EPISODE_MAX_BODY_BYTES);
}
