#!/usr/bin/env node
/**
 * Mandatory pre-assembly zh-TW audio pronunciation & integrity auditor (0 API cost).
 *
 * Uses local blind faster-whisper transcription + pinyin-pro syllable/tone diffing
 * to catch:
 *   1. Mispronounced Chinese characters (e.g. 鯖 qīng -> 生 shēng)
 *   2. Missing/truncated words or double-readings
 *   3. Abnormally slow/fast CPS outliers
 *
 * Usage:
 *   node tools/video/tts/audit-zhtw-audio.mjs <episodeDir> [--model small] [--only id1,id2]
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { pinyin } from "pinyin-pro";
import { substitutions, termPattern } from "../core/lexicon.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const DRIVE_LEXICON = path.join(REPO_ROOT, ".cache", "video-drive", "rules", "_規則", "通用", "lexicon.json");
const DRIVE_CJK_OVERRIDES = path.join(REPO_ROOT, ".cache", "video-drive", "rules", "_規則", "通用", "cjk-pronunciation-overrides.json");
const REPO_LEXICON = path.join(REPO_ROOT, "docs", "videos", "lexicon.json");
const WHISPER_PY = path.join(HERE, "whisper_transcribe_batch.py");

const DIGIT_ZH = { "0": "零", "1": "一", "2": "二", "3": "三", "4": "四", "5": "五", "6": "六", "7": "七", "8": "八", "9": "九" };
const FILLERS = new Set(["啊", "喔", "哦", "欸", "耶", "餒", "呢", "啦", "吧", "嘛", "呀", "哈", "嗯", "哼", "噢"]);

const TW_ACCEPTABLE_PAIRS = new Set([
  "液:yi:ye", "企業:qi", "垃圾:le:la", "塑膠:su:suo", "蝸:gua:wo", "蛤:ge:ha",
  "和:han:he", "血:xie:xue", "菌:jun:qun", "微:wei", "驟:zou:zhou",
  "括:gua:kuo", "偽:wei", "亞:ya", "期:qi", "俄:e", "法:fa", "炸:zha",
]);

function intToZh(s) {
  const n = Number(s);
  if (!Number.isFinite(n) || n > 99999999) return [...s].map((d) => DIGIT_ZH[d] || d).join("");
  if (n === 0) return "零";
  const units = ["", "十", "百", "千", "萬", "十", "百", "千"];
  const digits = [...String(n)].map(Number);
  let out = "";
  for (let i = 0; i < digits.length; i++) {
    const d = digits[i];
    const pos = digits.length - 1 - i;
    if (d === 0) {
      if (pos === 4) out += "萬";
      else if (out && !out.endsWith("零")) out += "零";
    } else {
      if (!(d === 1 && pos % 4 === 1 && (i === 0 || out.endsWith("萬")))) out += DIGIT_ZH[String(d)];
      out += units[pos] || "";
    }
  }
  return out.replace(/零+$/g, "").replace(/零萬/g, "萬");
}

export function numToZh(str) {
  return String(str)
    .replace(/(\d+)\.(\d+)/g, (_, a, b) => `${intToZh(a)}點${[...b].map((d) => DIGIT_ZH[d] || d).join("")}`)
    .replace(/(\d+)%/g, (_, a) => `百分之${intToZh(a)}`)
    .replace(/\d+/g, (m) => (m.length === 4 && /^(19|20)\d\d$/.test(m) ? [...m].map((d) => DIGIT_ZH[d]).join("") : intToZh(m)));
}

export function normalizeForPinyin(raw) {
  return numToZh(String(raw || ""))
    .replace(/[，。！？、：「」『』（）()《》〈〉；…—－\-–,.:;!?'"“”‘’\s·•‧~～]/g, "")
    .trim();
}

export function toPhonemeUnits(text) {
  const norm = normalizeForPinyin(text);
  const units = [];
  let i = 0;
  while (i < norm.length) {
    const ch = norm[i];
    if (/[\u4e00-\u9fff]/.test(ch)) {
      const pyTone = pinyin(ch, { toneType: "symbol" }).toLowerCase();
      const pyBase = pinyin(ch, { toneType: "none" }).toLowerCase();
      units.push({ kind: "cjk", ch, pyTone, pyBase });
      i++;
    } else if (/[A-Za-z0-9]/.test(ch)) {
      let j = i;
      while (j < norm.length && /[A-Za-z0-9]/.test(norm[j])) j++;
      const w = norm.slice(i, j).toLowerCase();
      units.push({ kind: "latin", ch: w, pyTone: w, pyBase: w });
      i = j;
    } else {
      i++;
    }
  }
  return units;
}

export function alignUnits(exp, got) {
  const n = exp.length;
  const m = got.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = 0; i <= n; i++) dp[i][0] = i;
  for (let j = 0; j <= m; j++) dp[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const cost = exp[i - 1].pyBase === got[j - 1].pyBase ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  const ops = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && exp[i - 1].pyBase === got[j - 1].pyBase && dp[i][j] === dp[i - 1][j - 1]) {
      ops.push({ op: exp[i - 1].pyTone === got[j - 1].pyTone ? "eq" : "tone", exp: exp[i - 1], got: got[j - 1] });
      i--;
      j--;
    } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
      ops.push({ op: "sub", exp: exp[i - 1], got: got[j - 1] });
      i--;
      j--;
    } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
      ops.push({ op: "del", exp: exp[i - 1], got: null });
      i--;
    } else {
      ops.push({ op: "ins", exp: null, got: got[j - 1] });
      j--;
    }
  }
  ops.reverse();
  return ops;
}

function taiwanFuzzyBase(pyBase) {
  return String(pyBase || "")
    .replace(/^zh/, "z")
    .replace(/^ch/, "c")
    .replace(/^sh/, "s")
    .replace(/ing$/, "in")
    .replace(/eng$/, "en")
    .replace(/ang$/, "an");
}

function isTaiwanAccentSoft(e, g) {
  if (e.kind !== "cjk" || g.kind !== "cjk") return false;
  return e.pyBase !== g.pyBase && taiwanFuzzyBase(e.pyBase) === taiwanFuzzyBase(g.pyBase);
}

function isHarmlessSub(e, g) {
  if ((e.ch === "二" && g.ch === "兩") || (e.ch === "兩" && g.ch === "二")) return true;
  for (const p of TW_ACCEPTABLE_PAIRS) {
    const parts = p.split(":");
    if (e.ch === parts[0] && parts.slice(1).includes(g.pyBase)) return true;
  }
  return false;
}

export function applySpokenLexicon(text, { latinTerms = {}, cjkOverrides = {} } = {}) {
  let s = String(text ?? "");
  const subEntries = substitutions({ terms: latinTerms });
  const subMap = new Map(subEntries);
  const subRe = termPattern(subEntries);
  if (subRe) s = s.replace(subRe, (m) => subMap.get(m) ?? m);
  const cjkEntries = Object.entries(cjkOverrides)
    .filter(([, v]) => typeof v === "string" && v.length > 0)
    .sort(([a], [b]) => b.length - a.length);
  for (const [k, v] of cjkEntries) {
    if (s.includes(k)) s = s.replaceAll(k, v);
  }
  return s;
}

export function evaluateLine({ id, speaker = "", intended, spoken = intended, heard, duration = 0 }) {
  const expUnits = toPhonemeUnits(spoken);
  const gotUnits = toPhonemeUnits(heard);
  const ops = alignUnits(expUnits, gotUnits);

  const softAccentSubs = ops.filter((o) => o.op === "sub" && !isHarmlessSub(o.exp, o.got) && isTaiwanAccentSoft(o.exp, o.got));
  const realSubs = ops.filter((o) => o.op === "sub" && !isHarmlessSub(o.exp, o.got) && !isTaiwanAccentSoft(o.exp, o.got));
  const realDels = ops.filter((o) => o.op === "del" && !FILLERS.has(o.exp.ch));
  const realIns = ops.filter((o) => o.op === "ins" && !FILLERS.has(o.got.ch));
  const toneDiffs = ops.filter((o) => o.op === "tone");

  const unitLen = expUnits.length;
  const cps = duration > 0 ? Number((unitLen / duration).toFixed(2)) : 0;
  const errRate = unitLen > 0 ? Number(((realSubs.length + realDels.length + realIns.length) / unitLen).toFixed(3)) : 0;

  const issues = [];
  let severity = "pass";

  if (!String(heard || "").trim()) {
    severity = "blocker";
    issues.push("empty_transcript");
  }
  if (realSubs.length > 0) {
    severity = "blocker";
    issues.push("mispronunciation:" + realSubs.map((o) => `${o.exp.ch}(${o.exp.pyTone})->${o.got.ch}(${o.got.pyTone})`).join(","));
  }
  if (realDels.length >= 2 || (realDels.length >= 1 && unitLen <= 6)) {
    severity = "blocker";
    issues.push("dropped:" + realDels.map((o) => o.exp.ch).join(""));
  } else if (realDels.length === 1) {
    if (severity === "pass") severity = "warn";
    issues.push("minor_drop:" + realDels[0].exp.ch);
  }
  if (realIns.length >= 2) {
    severity = "blocker";
    issues.push("extra_or_double:" + realIns.map((o) => o.got.ch).join(""));
  } else if (realIns.length === 1) {
    if (severity === "pass") severity = "warn";
    issues.push("minor_extra:" + realIns[0].got.ch);
  }
  if (cps > 0 && (cps < 2.8 || cps > 7.5)) {
    severity = "blocker";
    issues.push(`cps_outlier:${cps}`);
  }
  if (severity === "pass" && softAccentSubs.length > 0) {
    severity = "warn";
    issues.push("tw_accent_soft:" + softAccentSubs.map((o) => `${o.exp.ch}(${o.exp.pyTone})->${o.got.ch}(${o.got.pyTone})`).join(","));
  }
  if (severity === "pass" && toneDiffs.length > 0) {
    severity = "warn";
    issues.push("tone_diff:" + toneDiffs.map((o) => `${o.exp.ch}(${o.exp.pyTone})->${o.got.ch}(${o.got.pyTone})`).join(","));
  }

  return {
    id,
    speaker,
    severity,
    cps,
    duration,
    errRate,
    intended,
    ...(spoken !== intended ? { spokenSent: spoken } : {}),
    heard: String(heard || ""),
    issues,
  };
}

function readJsonOrEmpty(filePath) {
  if (!filePath || !existsSync(filePath)) return {};
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function runCli() {
  const BASE = process.argv[2];
  if (!BASE || BASE.startsWith("-")) {
    console.error("Usage: node tools/video/tts/audit-zhtw-audio.mjs <episodeDir> [--model small] [--only id1,id2]");
    process.exit(2);
  }

  const modelIdx = process.argv.indexOf("--model");
  const WHISPER_MODEL = modelIdx >= 0 && process.argv[modelIdx + 1] ? process.argv[modelIdx + 1] : "small";
  const escalateIdx = process.argv.indexOf("--escalate");
  const ESCALATE_MODEL = escalateIdx >= 0 && process.argv[escalateIdx + 1] ? process.argv[escalateIdx + 1] : null;
  const onlyIdx = process.argv.indexOf("--only");
  const ONLY_IDS = onlyIdx >= 0 && process.argv[onlyIdx + 1]
    ? new Set(process.argv[onlyIdx + 1].split(",").map((s) => s.trim()).filter(Boolean))
    : null;

  const doc = JSON.parse(readFileSync(path.join(BASE, "video.json"), "utf8"));
  const globalLex = readJsonOrEmpty(existsSync(DRIVE_LEXICON) ? DRIVE_LEXICON : REPO_LEXICON).terms || {};
  const epLex = readJsonOrEmpty(path.join(BASE, "story-lexicon", "terms.json")).terms || {};
  const latinTerms = { ...globalLex, ...epLex };

  const driveCjk = readJsonOrEmpty(DRIVE_CJK_OVERRIDES).terms || {};
  const epCjk = readJsonOrEmpty(path.join(BASE, "story-lexicon", "cjk_overrides.json")).terms || {};
  const cjkOverrides = { ...driveCjk, ...epCjk };

  const lines = [];
  for (const sc of doc.scenes || []) {
    for (const l of sc.lines || []) {
      if (ONLY_IDS && !ONLY_IDS.has(l.id)) continue;
      const candidates = [
        path.join(BASE, "audio_clean", `${l.id}.trim.wav`),
        path.join(BASE, "audio_clean", `${l.id}.wav`),
        path.join(BASE, "audio_raw", `${l.id}.wav`),
        path.join(BASE, "audio", `${l.id}.wav`),
      ];
      const wav = candidates.find((p) => existsSync(p));
      if (!wav) continue;
      const sha256 = createHash("sha256").update(readFileSync(wav)).digest("hex");
      const spoken = applySpokenLexicon(l.text, { latinTerms, cjkOverrides });
      lines.push({ id: l.id, speaker: l.speaker || "", text: l.text, spoken, wav, sha256 });
    }
  }

  if (lines.length === 0) {
    console.error(`[${doc.slug}] No synthesized WAV files found to audit.`);
    process.exit(1);
  }

  const reviewDir = path.join(BASE, "review");
  mkdirSync(reviewDir, { recursive: true });
  const manifestPath = path.join(reviewDir, "_whisper-manifest.json");
  const cachePath = path.join(reviewDir, "whisper-cache.json");

  function runWhisper(subset, modelName) {
    writeFileSync(manifestPath, JSON.stringify(subset.map(({ id, wav, sha256 }) => ({ id, wav, sha256 })), null, 2));
    const rawOut = execFileSync("python3", [WHISPER_PY, "--input", manifestPath, "--cache", cachePath, "--model", modelName], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "inherit"],
    });
    return JSON.parse(rawOut);
  }

  console.log(`[${doc.slug}] Running blind faster-whisper (${WHISPER_MODEL}) audio audit on ${lines.length} WAV clips...`);
  const transcripts = runWhisper(lines, WHISPER_MODEL);

  let results = lines.map((l) => {
    const tr = transcripts[l.id] || { text: "", duration: 0 };
    return evaluateLine({
      id: l.id,
      speaker: l.speaker,
      intended: l.text,
      spoken: l.spoken,
      heard: tr.text,
      duration: tr.duration,
    });
  });

  if (ESCALATE_MODEL && ESCALATE_MODEL !== WHISPER_MODEL) {
    const flaggedIds = new Set(results.filter((r) => r.severity === "blocker").map((r) => r.id));
    if (flaggedIds.size > 0) {
      const subset = lines.filter((l) => flaggedIds.has(l.id));
      console.log(`[${doc.slug}] Escalating ${subset.length} flagged clip(s) to faster-whisper (${ESCALATE_MODEL})...`);
      const tr2 = runWhisper(subset, ESCALATE_MODEL);
      results = results.map((r) => {
        if (!flaggedIds.has(r.id)) return r;
        const l = lines.find((x) => x.id === r.id);
        const t = tr2[r.id] || { text: "", duration: r.duration };
        const rec2 = evaluateLine({
          id: l.id,
          speaker: l.speaker,
          intended: l.text,
          spoken: l.spoken,
          heard: t.text,
          duration: t.duration,
        });
        return { ...rec2, escalatedFrom: r.heard, verifiedBy: ESCALATE_MODEL };
      });
    }
  }

  const blockers = results.filter((r) => r.severity === "blocker");
  const warnings = results.filter((r) => r.severity === "warn");

  const report = {
    slug: doc.slug,
    model: ESCALATE_MODEL ? `${WHISPER_MODEL}->${ESCALATE_MODEL}` : WHISPER_MODEL,
    auditedLines: lines.length,
    passCount: lines.length - blockers.length - warnings.length,
    warnCount: warnings.length,
    blockerCount: blockers.length,
    blockers,
    warnings,
  };

  writeFileSync(path.join(reviewDir, "zhtw-audio-audit.json"), JSON.stringify(report, null, 2) + "\n");

  const mdLines = [
    `# zh-TW Audio Pronunciation Audit — ${doc.slug}`,
    ``,
    `- **ASR Model**: \`faster-whisper (${report.model}, blind, 0 script hints)\``,
    `- **Audited Lines**: \`${lines.length}\``,
    `- **PASS**: \`${report.passCount}\` | **WARN**: \`${report.warnCount}\` | **BLOCKERS**: \`${report.blockerCount}\``,
    ``,
    `## Blockers (${blockers.length})`,
    ...(blockers.length === 0
      ? ["(none — 0 pronunciation/truncation blockers)"]
      : blockers.map((b) => `- **${b.id}** (${b.speaker}, ${b.cps} cps): ${b.issues.join(" ; ")}\n  - 原稿: \`${b.intended}\`\n  - 實聽: \`${b.heard}\``)),
    ``,
    `## Warnings (${warnings.length})`,
    ...(warnings.length === 0
      ? ["(none)"]
      : warnings.slice(0, 40).map((w) => `- **${w.id}** (${w.speaker}): ${w.issues.join(" ; ")} | 原稿: \`${w.intended}\` | 實聽: \`${w.heard}\``)),
  ];
  writeFileSync(path.join(reviewDir, "zhtw-audio-audit.md"), mdLines.join("\n") + "\n");

  const waiverFile = path.join(reviewDir, "zhtw-audio-audit-waivers.json");
  const waivers = readJsonOrEmpty(waiverFile);
  const unresolved = blockers.filter((b) => !waivers[b.id]);

  console.log(`[${doc.slug}] AUDIT SUMMARY: audited=${lines.length} | PASS=${report.passCount} | WARN=${report.warnCount} | BLOCKERS=${report.blockerCount} (unresolved=${unresolved.length})`);
  for (const b of unresolved.slice(0, 20)) {
    console.log(`  [BLOCKER] ${b.id} (${b.speaker}): ${b.issues.join(" ; ")}`);
    console.log(`            intended: ${b.intended}`);
    console.log(`            heard   : ${b.heard}`);
  }
  if (unresolved.length > 0) process.exit(1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runCli();
