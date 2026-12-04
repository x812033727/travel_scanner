/**
 * Google Drive (`rclone`) bundle discovery & pull helper for `mokaair-youtube-studio`.
 *
 * Allows cloud chats to list and pull `*-upload.zip` (or unpacked bundle folders)
 * straight from Mokaair's Google Drive (`videobackup:`) onto VPS local disk before
 * uploading into YouTube Studio via Chrome CDP.
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { loadMokaairBundle } from "./bundle-loader.mjs";
import { resolveDriveRemote, resolveRcloneConfig, resolveStagingDir } from "./config.mjs";

const execFileAsync = promisify(execFile);

export function sanitizeDrivePath(drivePath, { defaultRemote = resolveDriveRemote() } = {}) {
  const raw = String(drivePath || "").trim();
  if (!raw) throw new Error("drivePath is required.");
  if (raw.includes("..") || raw.includes("\0")) {
    throw new Error(`Unsafe drivePath rejected: "${raw}"`);
  }
  // Normalize Windows backslashes to forward slashes for rclone remotes
  const normalized = raw.replace(/\\/g, "/");
  if (/^[A-Za-z0-9_.-]+:/.test(normalized)) {
    return normalized;
  }
  const cleanRel = normalized.replace(/^\/+/, "");
  return `${defaultRemote}${cleanRel}`;
}

export function buildRcloneArgs(baseArgs, { rcloneConfig = resolveRcloneConfig() } = {}) {
  return rcloneConfig ? ["--config", rcloneConfig, ...baseArgs] : [...baseArgs];
}

export async function checkRcloneAvailable({ env = process.env, rcloneConfig = resolveRcloneConfig({ env }) } = {}) {
  try {
    const args = buildRcloneArgs(["listremotes"], { rcloneConfig });
    const { stdout } = await execFileAsync("rclone", args, { timeout: 15_000, env });
    const remotes = String(stdout || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return { available: true, rcloneConfig: rcloneConfig || null, remotes };
  } catch (err) {
    return {
      available: false,
      rcloneConfig: rcloneConfig || null,
      remotes: [],
      error: err?.message || String(err),
    };
  }
}

const NON_UPLOAD_FOLDER_EXCLUDES = Object.freeze([
  "製作檔/**",
  "_舊版/**",
  "keyframes/**",
  "recordings/**",
  "主機檔/**",
  "教訓/**",
  "縮圖_*/**",
  "narration.wav",
  "timeline.json",
]);

/**
 * Lists upload bundles (`*-upload*.zip` archives and unpacked episode folders containing
 * `metadata.json` / `final.mp4`) under a Google Drive remote path, bounded by `maxDepth`
 * so huge Drive trees return quickly instead of timing out.
 */
export async function listDriveBundles({
  remotePath = "",
  query = "",
  maxResults = 30,
  maxDepth = null,
  env = process.env,
  rcloneConfig = resolveRcloneConfig({ env }),
} = {}) {
  const target = remotePath
    ? sanitizeDrivePath(remotePath, { defaultRemote: resolveDriveRemote({ env }) })
    : resolveDriveRemote({ env });

  const effectiveDepth = Math.max(
    1,
    Math.min(5, Number(maxDepth) || (remotePath ? 2 : 2)),
  );
  const args = buildRcloneArgs(
    [
      "lsjson",
      "--recursive",
      "--max-depth",
      String(effectiveDepth),
      "--exclude",
      "製作檔/**",
      "--exclude",
      "_舊版/**",
      "--exclude",
      "keyframes/**",
      "--exclude",
      "recordings/**",
      target,
    ],
    { rcloneConfig },
  );
  const { stdout } = await execFileAsync("rclone", args, {
    timeout: 45_000,
    maxBuffer: 16 * 1024 * 1024,
    env,
  });

  const entries = JSON.parse(String(stdout || "[]"));
  const needle = String(query || "").trim().toLowerCase();
  const basePrefix = target.endsWith(":") ? target : `${target.replace(/\/+$/, "")}/`;

  // Collect zip bundles + unpacked episode folders (folders containing metadata.json or final.mp4)
  const items = [];
  const folderMap = new Map();

  for (const e of entries) {
    const relPath = String(e.Path || e.Name || "").replace(/^\/+/, "");
    if (!e.IsDir && /-upload[^/]*\.zip$/i.test(e.Name || "")) {
      items.push({
        kind: "zip",
        name: e.Name,
        drivePath: `${basePrefix}${relPath}`,
        sizeBytes: Number(e.Size || 0),
        sizeMb: Number((Number(e.Size || 0) / (1024 * 1024)).toFixed(1)),
        modTime: e.ModTime || null,
      });
      continue;
    }
    if (!e.IsDir && (e.Name === "metadata.json" || e.Name === "final.mp4")) {
      const parentRel = path.posix.dirname(relPath);
      const key = parentRel === "." ? "" : parentRel;
      const cur = folderMap.get(key) || {
        kind: "folder",
        name: key ? path.posix.basename(key) : target,
        drivePath: key ? `${basePrefix}${key}` : target.replace(/\/+$/, ""),
        hasMetadata: false,
        hasVideo: false,
        videoSizeBytes: 0,
        modTime: null,
      };
      if (e.Name === "metadata.json") cur.hasMetadata = true;
      if (e.Name === "final.mp4") {
        cur.hasVideo = true;
        cur.videoSizeBytes = Number(e.Size || 0);
      }
      if (!cur.modTime || Date.parse(e.ModTime || 0) > Date.parse(cur.modTime || 0)) {
        cur.modTime = e.ModTime || cur.modTime;
      }
      folderMap.set(key, cur);
    }
  }

  for (const folder of folderMap.values()) {
    if (folder.hasMetadata) {
      items.push({
        kind: "folder",
        name: folder.name,
        drivePath: folder.drivePath,
        hasVideo: folder.hasVideo,
        sizeBytes: folder.videoSizeBytes,
        sizeMb: Number((folder.videoSizeBytes / (1024 * 1024)).toFixed(1)),
        modTime: folder.modTime,
      });
    }
  }

  // If no bundles found at this depth (e.g. top-level Drive root), also return child folders to guide browsing
  const directories = entries
    .filter((e) => e.IsDir && !String(e.Path || "").includes("/"))
    .filter((e) => !needle || String(e.Name || "").toLowerCase().includes(needle))
    .map((e) => ({
      name: e.Name,
      drivePath: `${basePrefix}${String(e.Path || e.Name || "").replace(/^\/+/, "")}`,
    }));

  const filtered = items
    .filter((item) => !needle || `${item.name} ${item.drivePath}`.toLowerCase().includes(needle))
    .sort((a, b) => Date.parse(b.modTime || 0) - Date.parse(a.modTime || 0))
    .slice(0, Math.max(1, Math.min(200, Number(maxResults) || 30)));

  return {
    ok: true,
    remoteRoot: target,
    maxDepth: effectiveDepth,
    count: filtered.length,
    bundles: filtered,
    ...(filtered.length === 0 ? { directories: directories.slice(0, 50) } : {}),
  };
}

function runProcess(cmd, args, { env = process.env, signal = null, onLine = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env });
    let stdout = "";
    let stderr = "";

    const handleChunk = (text) => {
      if (!onLine) return;
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) onLine(trimmed);
      }
    };

    child.stdout?.on("data", (d) => {
      const s = d.toString("utf8");
      stdout += s;
      handleChunk(s);
    });
    child.stderr?.on("data", (d) => {
      const s = d.toString("utf8");
      stderr += s;
      handleChunk(s);
    });

    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {}
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        reject(new Error("Operation cancelled."));
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    child.on("error", (err) => {
      if (signal) signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      if (signal) signal.removeEventListener("abort", onAbort);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`${cmd} exited with code ${code}: ${stderr.slice(-400) || stdout.slice(-400)}`));
      }
    });
  });
}

function findBundleDirWithMetadata(rootDir) {
  if (fs.existsSync(path.join(rootDir, "metadata.json"))) {
    return rootDir;
  }
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const candidate = path.join(rootDir, ent.name);
    if (fs.existsSync(path.join(candidate, "metadata.json"))) {
      return candidate;
    }
  }
  return null;
}

/**
 * Safely extracts a zip archive with zip-slip protection.
 */
async function extractZipSafe(zipPath, destDir, { env = process.env, signal = null } = {}) {
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === "win32") {
    const psScript = `
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $z = [System.IO.Compression.ZipFile]::OpenRead($args[0])
      $dest = [System.IO.Path]::GetFullPath($args[1])
      try {
        foreach ($e in $z.Entries) {
          if (-not $e.Name) { continue }
          $out = [System.IO.Path]::GetFullPath((Join-Path $dest $e.FullName))
          if (-not $out.StartsWith($dest, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "Zip slip rejected: $($e.FullName)"
          }
          $dir = [System.IO.Path]::GetDirectoryName($out)
          if ($dir) { [System.IO.Directory]::CreateDirectory($dir) | Out-Null }
          [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, $out, $true)
        }
      } finally { $z.Dispose() }
    `;
    await runProcess("powershell", ["-NoProfile", "-Command", psScript, zipPath, destDir], { env, signal });
    return;
  }

  // Linux / macOS: use python3 zipfile with strict zip-slip check (always available on Ubuntu VPS)
  const pyCode = [
    "import os, sys, zipfile",
    "zpath, dest = sys.argv[1], os.path.realpath(sys.argv[2])",
    "with zipfile.ZipFile(zpath, 'r') as zf:",
    "  for m in zf.infolist():",
    "    if m.is_dir(): continue",
    "    out = os.path.realpath(os.path.join(dest, m.filename))",
    "    if not (out == dest or out.startswith(dest + os.sep)):",
    "      raise RuntimeError('Zip slip rejected: ' + m.filename)",
    "    os.makedirs(os.path.dirname(out), exist_ok=True)",
    "    with zf.open(m, 'r') as src, open(out, 'wb') as dst:",
    "      while True:",
    "        chunk = src.read(1024 * 1024)",
    "        if not chunk: break",
    "        dst.write(chunk)",
  ].join("\n");
  await runProcess("python3", ["-c", pyCode, zipPath, destDir], { env, signal });
}

/**
 * Pulls a `*-upload.zip` (or directory) from Google Drive into local staging,
 * extracts it safely if zipped, and returns the parsed bundle summary + path.
 */
export async function pullDriveBundle({
  drivePath,
  runtimeHome,
  env = process.env,
  rcloneConfig = resolveRcloneConfig({ env }),
  excludeVideo = false,
  excludeDubs = false,
  signal = null,
  onProgress = null,
} = {}) {
  const remoteSpec = sanitizeDrivePath(drivePath, { defaultRemote: resolveDriveRemote({ env }) });
  const baseName = path.posix.basename(remoteSpec.replace(/^[^:]+:/, "").replace(/\/+$/, "")) || "bundle";
  const slug = baseName
    .replace(/\.zip$/i, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "") || `bundle_${Date.now()}`;

  const stagingRoot = resolveStagingDir(runtimeHome);
  const workDir = path.join(stagingRoot, slug);
  fs.mkdirSync(workDir, { recursive: true });

  const isZip = /\.zip$/i.test(baseName);
  if (isZip) {
    const localZip = path.join(workDir, baseName);
    if (onProgress) onProgress(`Pulling ${remoteSpec} via rclone...`);
    const args = buildRcloneArgs(
      ["copyto", "--stats", "5s", "--stats-one-line", "-v", remoteSpec, localZip],
      { rcloneConfig },
    );
    await runProcess("rclone", args, {
      env,
      signal,
      onLine: (line) => {
        if (onProgress && /Transferred:|%|ETA/i.test(line)) onProgress(line);
      },
    });

    const extractDir = path.join(workDir, "unpacked");
    fs.rmSync(extractDir, { recursive: true, force: true });
    if (onProgress) onProgress(`Extracting ${baseName}...`);
    await extractZipSafe(localZip, extractDir, { env, signal });

    const bundleDir = findBundleDirWithMetadata(extractDir);
    if (!bundleDir) {
      throw new Error(`Extracted "${baseName}" but metadata.json was not found inside.`);
    }
    const bundle = loadMokaairBundle(bundleDir);
    return {
      ok: true,
      drivePath: remoteSpec,
      localZip,
      bundleDir,
      slug: bundle.slug,
      title: bundle.title,
      hasVideo: Boolean(bundle.videoPath),
      hasThumbnail: Boolean(bundle.thumbnailPath),
      hasDefaultSubtitle: Boolean(bundle.defaultSubtitlePath),
      languagesCount: bundle.languages.length,
      localizedThumbnailsCount: bundle.languages.filter((l) => l.wantThumbnail).length,
      dubsCount: bundle.languages.filter((l) => l.wantDub).length,
    };
  }

  // Directory remote — exclude heavy working subfolders (`製作檔`, `_舊版`, `keyframes`, `recordings`, etc.)
  const extractDir = path.join(workDir, "unpacked");
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.mkdirSync(extractDir, { recursive: true });
  if (onProgress) onProgress(`Copying Drive folder ${remoteSpec} via rclone (upload assets only)...`);
  const extraExcludes = [
    ...(excludeVideo ? ["final.mp4", "*.mp4"] : []),
    ...(excludeDubs ? ["dubs/**", "dub.*.m4a", "dub.*.mp3", "dub.*.wav"] : []),
  ];
  const excludeArgs = [...NON_UPLOAD_FOLDER_EXCLUDES, ...extraExcludes].flatMap((pattern) => ["--exclude", pattern]);
  const args = buildRcloneArgs(
    ["copy", "--stats", "5s", "--stats-one-line", "-v", ...excludeArgs, remoteSpec, extractDir],
    { rcloneConfig },
  );
  await runProcess("rclone", args, {
    env,
    signal,
    onLine: (line) => {
      if (onProgress && /Transferred:|%|ETA/i.test(line)) onProgress(line);
    },
  });
  const bundleDir = findBundleDirWithMetadata(extractDir);
  if (!bundleDir) {
    throw new Error(`Copied "${remoteSpec}" but metadata.json was not found inside.`);
  }
  const bundle = loadMokaairBundle(bundleDir);
  return {
    ok: true,
    drivePath: remoteSpec,
    localZip: null,
    bundleDir,
    slug: bundle.slug,
    title: bundle.title,
    hasVideo: Boolean(bundle.videoPath),
    hasThumbnail: Boolean(bundle.thumbnailPath),
    hasDefaultSubtitle: Boolean(bundle.defaultSubtitlePath),
    languagesCount: bundle.languages.length,
    localizedThumbnailsCount: bundle.languages.filter((l) => l.wantThumbnail).length,
    dubsCount: bundle.languages.filter((l) => l.wantDub).length,
  };
}
