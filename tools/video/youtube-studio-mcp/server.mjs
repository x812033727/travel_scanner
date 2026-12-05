#!/usr/bin/env node
/**
 * Zero-dependency MCP JSON-RPC 2.0 server (`mokaair-youtube-studio`) exposing
 * 13 tools for YouTube Studio automation over Chrome DevTools Protocol (CDP):
 *   - Multi-channel / brand account inspection & switching
 *   - Google Drive (`rclone`) bundle discovery & pull (`*-upload.zip`)
 *   - Full from-scratch 9-language upload (video, main + localized thumbnails,
 *     AI altered content disclosure, tags, category, monetization, ad suitability,
 *     9-language metadata, 9-language .srt subtitles, 8-language audio dubs)
 *   - Idempotent resume & automatic failed-audio-track self-healing
 *   - Two-phase `confirm_token` publish / schedule guardrail
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { MCP_SERVER_NAME, MCP_SERVER_VERSION, VALID_DRAFT_VISIBILITIES, VALID_VISIBILITIES } from "./config.mjs";
import { YouTubeStudioOrchestrator } from "./orchestrator.mjs";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"];

export const MCP_TOOLS = Object.freeze([
  {
    name: "yt_status",
    description:
      "Check YouTube Studio Chrome session authentication, active channel ID/name, UI language, Chrome/rclone availability, and profile lock state.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        profile: { type: "string", description: "Isolated Chrome profile name (default: 'default')." },
        probeRemote: { type: "boolean", description: "Probe live studio.youtube.com session via CDP (default: true)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yt_profiles",
    description: "List all local isolated YouTube Studio Chrome profiles and their busy/lock status.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "yt_channels",
    description: "List all YouTube channels and brand accounts accessible under the signed-in Google profile.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        profile: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yt_switch_channel",
    description: "Switch the active YouTube Studio channel / brand account by display name, @handle, or UC channelId.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        profile: { type: "string" },
        channel: { type: "string", description: "Channel display name or @handle (recommended for brand account switch)." },
        channelId: { type: "string", description: "YouTube UC... channel ID." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yt_list_drive_bundles",
    description:
      "Search and list YouTube upload bundles (`*-upload*.zip` archives and unpacked episode folders with `metadata.json` / `final.mp4`) on Google Drive (`videobackup:`), sorted newest first.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        remotePath: {
          type: "string",
          description: "Optional subfolder under videobackup: (e.g. 'AI劇/奇聞檔案局/W-商業與品牌奇聞').",
        },
        query: { type: "string", description: "Case-insensitive filename/path filter (e.g. 'W41' or 'kaldi')." },
        maxResults: { type: "integer", minimum: 1, maximum: 200 },
        maxDepth: { type: "integer", minimum: 1, maximum: 5, description: "Directory traversal depth (default: 2)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yt_pull_drive_bundle",
    description: "Pull and safely extract a `*-upload.zip` bundle (or folder) from Google Drive onto VPS local staging and inspect its metadata.json. Poll with yt_wait.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      required: ["drivePath"],
      properties: {
        drivePath: { type: "string", description: "Google Drive path (e.g. 'videobackup:AI劇/.../curio-w04-upload.zip')." },
        waitMs: { type: "integer", minimum: 0, maximum: 55000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yt_translations_status",
    description: "Read the live `/video/<videoId>/translations` table on YouTube Studio (audio dubs, subtitles, metadata, localized thumbnails, and any failed tracks).",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      required: ["videoId"],
      properties: {
        profile: { type: "string" },
        videoId: { type: "string", description: "11-character YouTube video ID." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yt_upload_bundle",
    description:
      "Enqueue async full from-scratch upload of a Mokaair bundle (`bundlePath` or Google Drive `drivePath`) to YouTube Studio as a safe Private/Unlisted draft (main video, thumbnails, AI disclosure, tags, category, monetization, ad suitability, 9-language metadata/subtitles/dubs/localized thumbnails). Poll with yt_wait.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        profile: { type: "string" },
        bundlePath: { type: "string", description: "Local unpacked bundle directory containing metadata.json." },
        drivePath: { type: "string", description: "Google Drive path to *-upload.zip or episode folder (auto-pulled & unpacked on VPS)." },
        projectSlug: { type: "string", description: "Optional Mokaair backend project slug (auto-detected from backup.json/metadata.json) to link youtube_video_id." },
        autoLinkProject: { type: "boolean", description: "Automatically link uploaded videoId to Mokaair backend project so it becomes「已連結」(default: true)." },
        channel: { type: "string", description: "Target channel name or @handle." },
        channelId: { type: "string", description: "Target channel UC... ID." },
        draftVisibility: { type: "string", enum: [...VALID_DRAFT_VISIBILITIES], description: "Safe initial visibility: 'private' (default) or 'unlisted'." },
        monetization: { type: "string", enum: ["on", "off"], description: "Monetization setting for YPP channels (default: 'on')." },
        playlists: { type: "array", items: { type: "string" }, description: "Optional playlist names override (auto-infers main series playlist for curio-*/sothatswhy-* when omitted)." },
        endScreenSourceVideo: { type: "string", description: "Optional template video title keyword for YouTube Studio 'Import from video' End Screen (defaults to MOKAAIR_YT_ENDSCREEN_SOURCE_VIDEO env var when configured)." },
        skipTranslations: { type: "boolean" },
        onlyLanguages: { type: "array", items: { type: "string" }, description: "Optional subset of ISO language codes (e.g. ['en','ja'])." },
        waitMs: { type: "integer", minimum: 0, maximum: 55000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yt_resume_bundle",
    description:
      "Enqueue async idempotent resume/repair for an existing YouTube videoId: fills missing thumbnail, category, video language, default & translated subtitles, localized thumbnails, and audio dubs (automatically deletes and re-uploads failed audio tracks). Poll with yt_wait.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      required: ["videoId"],
      properties: {
        profile: { type: "string" },
        videoId: { type: "string" },
        bundlePath: { type: "string" },
        drivePath: { type: "string" },
        projectSlug: { type: "string", description: "Optional Mokaair backend project slug to link youtube_video_id." },
        autoLinkProject: { type: "boolean", description: "Automatically link videoId to Mokaair backend project (default: true)." },
        channel: { type: "string" },
        channelId: { type: "string" },
        playlists: { type: "array", items: { type: "string" }, description: "Optional playlist names to ensure on /edit." },
        endScreenSourceVideo: { type: "string", description: "Optional template video title keyword to import End Screen from on /edit." },
        overwriteEdit: { type: "boolean", description: "Overwrite existing main title, main thumbnail, category, and video language on /edit." },
        overwriteTitle: { type: "boolean", description: "Update main title and localized titles when different from metadata.json." },
        overwriteMetadata: { type: "boolean", description: "Update existing localized titles in /translations." },
        overwriteThumbnails: { type: "boolean", description: "Replace existing main thumbnail and all localized thumbnails." },
        skipEdit: { type: "boolean" },
        skipTranslations: { type: "boolean" },
        skipDefaultSubtitle: { type: "boolean" },
        skipMetadata: { type: "boolean" },
        skipCaptions: { type: "boolean" },
        skipAudio: { type: "boolean" },
        skipThumbnails: { type: "boolean" },
        onlyLanguages: { type: "array", items: { type: "string" } },
        waitMs: { type: "integer", minimum: 0, maximum: 55000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yt_link_project",
    description:
      "Link an uploaded YouTube videoId (and optional publishAt) to a Mokaair backend video project slug so it transitions from「進行中」to「已連結」on /admin/videos.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      required: ["projectSlug", "videoId"],
      properties: {
        projectSlug: { type: "string", description: "Mokaair project slug (e.g. 'curio-w04-doraemon-after-fujiko')." },
        videoId: { type: "string", description: "11-character YouTube video ID." },
        publishAt: { type: "string", description: "Optional ISO timestamp with timezone (e.g. '2026-12-10T20:00:00+08:00')." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yt_plan_publish",
    description:
      "Create a two-phase publish/schedule plan for an uploaded video and issue a single-use 30-minute `confirmToken` (required before calling yt_publish).",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["videoId", "visibility"],
      properties: {
        profile: { type: "string" },
        videoId: { type: "string" },
        visibility: { type: "string", enum: [...VALID_VISIBILITIES] },
        publishAt: { type: "string", description: "ISO timestamp required when visibility='schedule' (e.g. '2026-12-10T20:00:00+08:00')." },
        timezone: { type: "string" },
        projectSlug: { type: "string", description: "Optional Mokaair backend project slug to update upon yt_publish." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yt_publish",
    description: "Consume a single-use `confirmToken` from yt_plan_publish and apply visibility or scheduled publish time on YouTube Studio.",
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      required: ["confirmToken"],
      properties: {
        confirmToken: { type: "string" },
        videoId: { type: "string" },
        projectSlug: { type: "string", description: "Optional Mokaair backend project slug to link/update publish_at." },
        autoLinkProject: { type: "boolean", description: "Automatically link/update backend project after publish (default: true)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yt_wait",
    description: "Long-poll (up to 55s) an async YouTube Studio job (yt_pull_drive_bundle, yt_upload_bundle, yt_resume_bundle) for progress logs and final result.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["jobId"],
      properties: {
        jobId: { type: "string" },
        waitMs: { type: "integer", minimum: 0, maximum: 55000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "yt_cancel",
    description: "Safely cancel a running async YouTube Studio job and release its Chrome profile lock.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["jobId"],
      properties: {
        jobId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
]);

function formatToolResult(payload, { isError = false } = {}) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    isError,
  };
}

export function createToolDispatcher(orchestrator = new YouTubeStudioOrchestrator()) {
  const handlers = {
    yt_status: (args) => orchestrator.status(args),
    yt_profiles: () => orchestrator.profiles(),
    yt_channels: (args) => orchestrator.channels(args),
    yt_switch_channel: (args) => orchestrator.switchChannel(args),
    yt_list_drive_bundles: (args) => orchestrator.listDriveBundles(args),
    yt_pull_drive_bundle: (args) => orchestrator.pullDriveBundle(args),
    yt_translations_status: (args) => orchestrator.translationsStatus(args),
    yt_upload_bundle: (args) => orchestrator.uploadBundle(args),
    yt_resume_bundle: (args) => orchestrator.resumeBundle(args),
    yt_link_project: (args) => orchestrator.linkProject(args),
    yt_plan_publish: (args) => orchestrator.planPublish(args),
    yt_publish: (args) => orchestrator.publish(args),
    yt_wait: (args) => orchestrator.wait(args),
    yt_cancel: (args) => orchestrator.cancel(args),
  };

  return async function dispatch(name, args = {}) {
    const fn = handlers[name];
    if (!fn) {
      return formatToolResult({ ok: false, error: `Unknown tool: ${name}` }, { isError: true });
    }
    try {
      const result = await fn(args || {});
      return formatToolResult(result, { isError: false });
    } catch (err) {
      return formatToolResult(
        {
          ok: false,
          tool: name,
          error: err?.message || String(err),
        },
        { isError: true },
      );
    }
  };
}

export async function handleJsonRpcMessage(msg, { dispatch }) {
  if (!msg || typeof msg !== "object") {
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
  }
  if (msg.id === undefined || msg.id === null) {
    // Notification (e.g., notifications/initialized)
    return null;
  }

  const { id, method, params } = msg;

  switch (method) {
    case "initialize": {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
          instructions:
            "Mokaair YouTube Studio MCP (Chrome CDP). Workflow: yt_status / yt_channels -> yt_list_drive_bundles -> yt_upload_bundle (or yt_resume_bundle) -> yt_wait -> yt_translations_status -> owner review -> yt_plan_publish -> owner confirmation -> yt_publish.",
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
    case "tools/call": {
      const result = await dispatch(params?.name, params?.arguments || {});
      return { jsonrpc: "2.0", id, result };
    }
    case "resources/list":
      return { jsonrpc: "2.0", id, result: { resources: [] } };
    case "prompts/list":
      return { jsonrpc: "2.0", id, result: { prompts: [] } };
    default:
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
  }
}

export function startStdioServer({
  orchestrator = new YouTubeStudioOrchestrator(),
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const dispatch = createToolDispatcher(orchestrator);
  let buffer = Buffer.alloc(0);
  let useContentLength = false;

  const send = (obj) => {
    const json = JSON.stringify(obj);
    if (useContentLength) {
      const byteLen = Buffer.byteLength(json, "utf8");
      stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      stdout.write(`${json}\n`);
    }
  };

  const processMessage = async (rawText) => {
    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    try {
      const response = await handleJsonRpcMessage(msg, { dispatch });
      if (response) send(response);
    } catch (err) {
      stderr.write(`[${MCP_SERVER_NAME}] Unhandled error: ${err?.stack || err}\n`);
      if (msg?.id !== undefined && msg?.id !== null) {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: err?.message || "Internal error" } });
      }
    }
  };

  const drainBuffer = () => {
    while (buffer.length > 0) {
      const textStart = buffer.subarray(0, Math.min(32, buffer.length)).toString("utf8");
      if (/^Content-Length:/i.test(textStart)) {
        useContentLength = true;
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;
        const headerText = buffer.subarray(0, headerEnd).toString("utf8");
        const lenMatch = headerText.match(/Content-Length:\s*(\d+)/i);
        if (!lenMatch) {
          buffer = buffer.subarray(headerEnd + 4);
          continue;
        }
        const contentLength = Number(lenMatch[1]);
        const bodyStart = headerEnd + 4;
        if (buffer.length < bodyStart + contentLength) return;
        const body = buffer.subarray(bodyStart, bodyStart + contentLength).toString("utf8");
        buffer = buffer.subarray(bodyStart + contentLength);
        void processMessage(body);
        continue;
      }

      const newlineIdx = buffer.indexOf("\n");
      if (newlineIdx === -1) return;
      const line = buffer.subarray(0, newlineIdx).toString("utf8").trim();
      buffer = buffer.subarray(newlineIdx + 1);
      if (line) void processMessage(line);
    }
  };

  stdin.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8")]);
    drainBuffer();
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  startStdioServer();
}
