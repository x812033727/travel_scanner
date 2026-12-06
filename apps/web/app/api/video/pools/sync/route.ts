import { NextRequest } from "next/server";
import { forwardPoolSync } from "../forward";

// What the site holds and whether the owner asked for a sync; then the round's end.
export async function GET(request: NextRequest) {
  return forwardPoolSync(request, "", "GET");
}

export async function POST(request: NextRequest) {
  return forwardPoolSync(request, "", "POST");
}
