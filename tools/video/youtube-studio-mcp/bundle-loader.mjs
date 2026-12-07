/**
 * Loader for Mokaair's standard YouTube upload bundle (`*-upload.zip` or unpacked directory).
 *
 * Recognizes:
 *   - `metadata.json` (title, description, tags, category_id, made_for_kids,
 *     contains_synthetic_media, default_language, localizations, language_choice, thumbnails)
 *   - `final.mp4` (optional for resume-only bundles like W42)
 *   - `thumbnail.png` / `thumbnail.jpg` (default thumbnail)
 *   - `thumbnail.<lang>.jpg` / `thumbnails/<lang>.jpg` (localized thumbnails)
 *   - `<lang>.srt` / `<lang>.vtt` (default + translated subtitles)
 *   - `dub.<lang>.m4a` / `dub.<lang>.mp3` / `dub.<lang>.wav` (multi-language audio dubs)
 */

import fs from "node:fs";
import path from "node:path";
import { normalizeProjectSlug } from "./backend-link.mjs";

export const CATEGORY_MAP = Object.freeze({
  "1": { zh: "電影與動畫", en: "Film & Animation" },
  "2": { zh: "汽機車", en: "Autos & Vehicles" },
  "10": { zh: "音樂", en: "Music" },
  "15": { zh: "寵物與動物", en: "Pets & Animals" },
  "17": { zh: "體育", en: "Sports" },
  "19": { zh: "旅遊與活動", en: "Travel & Events" },
  "20": { zh: "遊戲", en: "Gaming" },
  "22": { zh: "人物與網誌", en: "People & Blogs" },
  "23": { zh: "喜劇", en: "Comedy" },
  "24": { zh: "娛樂", en: "Entertainment" },
  "25": { zh: "新聞與政治", en: "News & Politics" },
  "26": { zh: "DIY 與生活百科", en: "Howto & Style" },
  "27": { zh: "教育", en: "Education" },
  "28": { zh: "科學與技術", en: "Science & Technology" },
  "29": { zh: "非營利組織與社會運動", en: "Nonprofits & Activism" },
});

/**
 * Maps Mokaair ISO language codes to exact YouTube Studio display names in
 * both Traditional Chinese (`zh-Hant-TW`) and English (`en`) UIs.
 * Priority-ordered matcher arrays avoid matching e.g. "英文（英國）" over "英文".
 */
export const STUDIO_LANGUAGE_LABELS = Object.freeze({
  "zh-TW": {
    exact: ["中文（台灣）", "中文 (台灣)", "Chinese (Taiwan)"],
    fallback: ["中文（繁體）", "Chinese (Traditional)"],
  },
  en: {
    exact: ["英文", "English"],
    fallback: ["英文（美國）", "English (United States)"],
  },
  ja: {
    exact: ["日文", "Japanese"],
    fallback: ["日語"],
  },
  ko: {
    exact: ["韓文", "Korean"],
    fallback: ["韓語"],
  },
  es: {
    exact: ["西班牙文（拉丁美洲）", "Spanish (Latin America)", "西班牙文", "Spanish"],
    fallback: ["西班牙文（西班牙）", "Spanish (Spain)"],
  },
  pt: {
    exact: ["葡萄牙文（巴西）", "Portuguese (Brazil)", "葡萄牙文", "Portuguese"],
    fallback: ["葡萄牙文（葡萄牙）"],
  },
  id: {
    exact: ["印尼文", "Indonesian"],
    fallback: ["印度尼西亞文"],
  },
  vi: {
    exact: ["越南文", "Vietnamese"],
    fallback: [],
  },
  th: {
    exact: ["泰文", "Thai"],
    fallback: [],
  },
});

function pickFirstExisting(dir, candidates) {
  for (const rel of candidates) {
    if (!rel) continue;
    const full = path.join(dir, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      return full;
    }
  }
  return null;
}

export function getLanguageLabels(code) {
  const key = String(code || "").trim();
  const entry = STUDIO_LANGUAGE_LABELS[key] || STUDIO_LANGUAGE_LABELS[key.toLowerCase()];
  if (entry) return entry;
  return { exact: [key], fallback: [] };
}

export function getCategoryLabels(categoryId) {
  const key = String(categoryId || "").trim();
  const entry = CATEGORY_MAP[key];
  if (entry) return [entry.zh, entry.en];
  return key ? [key] : [];
}

/**
 * Infers the main series YouTube playlist for standard Mokaair slugs when
 * `metadata.json` does not explicitly specify `playlists`.
 */
export function inferDefaultPlaylists(projectSlug) {
  const slug = String(projectSlug || "").trim().toLowerCase();
  if (slug.startsWith("curio-")) return ["奇聞檔案局"];
  if (slug.startsWith("sothatswhy-")) return ["原來如此事務所"];
  return [];
}

/**
 * Loads and normalizes a Mokaair upload bundle directory containing `metadata.json`.
 */
export function loadMokaairBundle(
  bundleDir,
  {
    draftVisibility = "private",
    channel = null,
    channelId = null,
    projectSlug = null,
    playlists = null,
    endScreenSourceVideo = null,
  } = {},
) {
  const dir = path.resolve(String(bundleDir));
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`Bundle directory not found: ${dir}`);
  }
  const metaPath = path.join(dir, "metadata.json");
  if (!fs.existsSync(metaPath)) {
    throw new Error(`metadata.json not found in bundle directory: ${dir}`);
  }
  const raw = JSON.parse(fs.readFileSync(metaPath, "utf8"));

  // Resolve Mokaair backend project slug: explicit arg -> backup.json -> metadata.json -> folder name
  let backupSlug = null;
  const backupPath = path.join(dir, "backup.json");
  if (fs.existsSync(backupPath)) {
    try {
      const backupJson = JSON.parse(fs.readFileSync(backupPath, "utf8"));
      backupSlug = backupJson?.slug || null;
    } catch {}
  }
  const resolvedProjectSlug =
    normalizeProjectSlug(projectSlug) ||
    normalizeProjectSlug(backupSlug) ||
    normalizeProjectSlug(raw.project_slug || raw.slug) ||
    normalizeProjectSlug(path.basename(dir));

  const defaultLang = String(raw.default_language || "zh-TW").trim();
  const videoPath = pickFirstExisting(dir, ["final.mp4", "video.mp4"]);
  const thumbnailPath = pickFirstExisting(dir, ["thumbnail.png", "thumbnail.jpg", "thumbnail.webp"]);
  const defaultSubtitlePath = pickFirstExisting(dir, [
    `${defaultLang}.srt`,
    `${defaultLang}.vtt`,
    path.join("captions", `${defaultLang}.srt`),
    path.join("captions", `${defaultLang}.vtt`),
  ]);

  const langCodes = Array.from(
    new Set([
      ...Object.keys(raw.language_choice || {}),
      ...Object.keys(raw.localizations || {}),
    ]),
  ).filter((code) => code && code !== defaultLang);

  const languages = langCodes.map((code) => {
    const choice = raw.language_choice?.[code] || { metadata: true, captions: true, dub: true };
    const loc = raw.localizations?.[code] || {};
    const declaredThumb = raw.thumbnails?.[code] || null;
    const subtitlePath = pickFirstExisting(dir, [
      `${code}.srt`,
      `${code}.vtt`,
      path.join("captions", `${code}.srt`),
      path.join("captions", `${code}.vtt`),
    ]);
    const dubPath = pickFirstExisting(dir, [
      `dub.${code}.m4a`,
      `dub.${code}.mp3`,
      `dub.${code}.wav`,
      path.join("dubs", `${code}.m4a`),
      path.join("dubs", `${code}.mp3`),
      path.join("dubs", `${code}.wav`),
      path.join("dubs", `dub.${code}.m4a`),
    ]);
    const localizedThumbnailPath = pickFirstExisting(dir, [
      `thumbnail.${code}.jpg`,
      `thumbnail.${code}.png`,
      `thumbnail.${code}.webp`,
      declaredThumb,
      path.join("thumbnails", `${code}.jpg`),
      path.join("thumbnails", `${code}.png`),
      path.join("thumbnails", `${code}.webp`),
    ]);
    const descFilePath = pickFirstExisting(dir, [
      raw.descriptions?.[code],
      `description.${code}.txt`,
      path.join("descriptions", `${code}.txt`),
    ]);
    const description =
      loc.description ||
      (descFilePath ? fs.readFileSync(descFilePath, "utf8").trim() : "");

    return {
      code,
      labels: getLanguageLabels(code),
      wantMetadata: choice.metadata !== false && Boolean(loc.title || description),
      wantCaptions: choice.captions !== false && Boolean(subtitlePath),
      wantDub: choice.dub !== false && Boolean(dubPath),
      wantThumbnail: Boolean(localizedThumbnailPath),
      title: String(loc.title || "").trim(),
      description: String(description || "").trim(),
      subtitlePath,
      dubPath,
      localizedThumbnailPath,
    };
  });

  const explicitPlaylists = Array.isArray(playlists)
    ? playlists.map((p) => String(p || "").trim()).filter(Boolean)
    : null;
  const metaPlaylists = Array.isArray(raw.playlists)
    ? raw.playlists.map((p) => String(p || "").trim()).filter(Boolean)
    : raw.playlist
      ? [String(raw.playlist).trim()].filter(Boolean)
      : [];
  const resolvedPlaylists =
    explicitPlaylists !== null
      ? explicitPlaylists
      : metaPlaylists.length > 0
        ? metaPlaylists
        : inferDefaultPlaylists(resolvedProjectSlug);

  const resolvedEndScreenSource =
    endScreenSourceVideo !== null && endScreenSourceVideo !== undefined
      ? String(endScreenSourceVideo).trim() || null
      : String(raw.end_screen_source_video || raw.endScreenSourceVideo || "").trim() || null;

  return {
    bundleDir: dir,
    slug: resolvedProjectSlug || path.basename(dir),
    projectSlug: resolvedProjectSlug,
    title: String(raw.title || "").trim(),
    description: String(raw.description || "").trim(),
    tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t).trim()).filter(Boolean) : [],
    categoryId: raw.category_id ? String(raw.category_id) : null,
    categoryLabels: getCategoryLabels(raw.category_id),
    madeForKids: Boolean(raw.made_for_kids ?? false),
    alteredContent:
      raw.contains_synthetic_media === undefined || raw.contains_synthetic_media === null
        ? null
        : Boolean(raw.contains_synthetic_media),
    defaultLanguage: defaultLang,
    defaultLanguageLabels: getLanguageLabels(defaultLang),
    videoPath,
    thumbnailPath,
    defaultSubtitlePath,
    languages,
    draftVisibility,
    channel,
    channelId,
    playlists: resolvedPlaylists,
    endScreenSourceVideo: resolvedEndScreenSource,
  };
}
