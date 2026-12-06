import { NextRequest } from "next/server";
import { problem } from "../../../speech/forward";
import { forwardPoolSync, SERIES_MAX_BODY_BYTES } from "../../forward";

const SERIES = new Set(["curio", "so-thats-why"]);

// One series of the topic pools, as the worker read it from Google Drive.
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ series: string }> },
) {
  const { series } = await context.params;
  if (!SERIES.has(series)) {
    return problem(404, "video_pool_series_unknown", "沒有這個題目池系列");
  }
  return forwardPoolSync(request, `/${series}`, "POST", SERIES_MAX_BODY_BYTES);
}
