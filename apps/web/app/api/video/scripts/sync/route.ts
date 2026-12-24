import { NextRequest } from "next/server";
import { forwardScriptSync } from "../forward";

// What the site holds and whether the owner asked for Drive to be read again; then the round's end.
export async function GET(request: NextRequest) {
  return forwardScriptSync(request, "", "GET");
}

export async function POST(request: NextRequest) {
  return forwardScriptSync(request, "", "POST");
}
