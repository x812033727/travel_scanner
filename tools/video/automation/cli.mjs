// `auto`: the pipeline running from the owner's settings (docs/videos/AUTOMATION.md). Each run
// does units of work until nothing can move — every video waits on the owner, or a new draft is
// not due yet — and exits; the worker's loop starts it again a few minutes later. `--once` does
// a single unit, for trying it by hand. After the units, once a run (and between units in a run
// longer than BACKUP_EVERY_MS), the backup copies the videos
// on YouTube to Google Drive (backup.mjs; also after a run that ended in an error) and the tidy
// clears the work files of the oldest video
// finished long enough ago that Drive has (tidy.mjs); with VIDEO_BRANCH_MIRROR on (production), the AI dramas'
// transfer/* branches are mirrored to Drive after the backup (branch-mirror.mjs); `tidy` runs that by hand, and
// `tidy --dry-run` only says what would go. `restyle --slug S` retells one of the worker's videos
// in the storytelling register (docs/videos/ILLUSTRATED.md §說書式旁白) through the listener's
// register pass; `--dry-run` only measures the script.
import { parseArgs } from "node:util";

import { resolveWorkBase, ROOT, stopRequested, UsageError } from "../core/paths.mjs";
import { syncRound } from "../pool-admin/sync.mjs";
import { driveOverviewRound } from "../drive-admin/sync.mjs";
import { scriptSyncRound } from "../script-admin/sync.mjs";
import { backupRound, CONFIG_ENV } from "./backup.mjs";
import { branchMirrorRound, mirrorOn } from "./branch-mirror.mjs";
import { restoreVideo } from "./restore.mjs";
import { AutomationError, automationClient } from "./client.mjs";
import { Automation } from "./flow.mjs";
import { shortsStep, ShortsWorker } from "./shorts.mjs";
import { DAYS_ENV, repositories, retentionFrom, roundLines, tidyBase, tidyRound } from "./tidy.mjs";

// A bound on one run, so a stage that keeps "succeeding" without moving cannot spin forever.
export const MAX_UNITS_PER_RUN = 40;
// A durable request (a writer, a translator, a caption reviewer: client.mjs) is polled 25 s, and
// one that runs longer used to wait for the next round: the 300 s sleep between runs and the
// recheck after it, about six minutes for a job of a minute and a half. A daily brief's eight
// languages are some 80 such requests in a row, and on 2026-10-30 they took seven hours. When
// only such jobs are left, the first lane now sleeps DURABLE_WAIT_MS and looks them up again in
// the same run, for at most MAX_RUN_WAIT_MS of sleep, then the run ends as before.
export const DURABLE_WAIT_MS = 45_000;
export const MAX_RUN_WAIT_MS = 15 * 60_000;
// The backup used to run only once a round ends, and a round with a daily brief in it runs for
// hours (seven on 2026-10-30); on 2026-11-01 four imported zhong-tian episodes waited a whole
// morning for their packages to be fetched (40 files a round, review-package.mjs) and copied. The
// first lane now also runs it between units once BACKUP_EVERY_MS has passed since the round
// began or the last one; the tidy still waits for the end of a whole round.
export const BACKUP_EVERY_MS = 10 * 60_000;

/**
 * The tidy at the end of a round of `auto`, given the round's video list from the site: the
 * lines it prints. It never stops the worker: a file that cannot go is reported, and anything
 * unexpected ends the tidy with a line while the round ends as usual.
 */
export function tidyAfterRound(ctx, site, backup) {
  try {
    const retention = retentionFrom(ctx.env);
    if (retention.off) return [];
    if (retention.problem) return [`tidy: not run: ${retention.problem}`];
    const where = tidyBase({ env: ctx.env, root: ctx.root, home: ctx.home });
    if (where.refused) return [`tidy: not run: ${where.refused}`];
    if (where.missing) return [];
    // ctx.tidyFs: tests hand in a file system whose removals fail; the worker uses node:fs.
    const round = tidyRound({ base: where.base, repos: repositories(ctx.root ?? ROOT), site: Array.isArray(site) ? site : null, backup, now: ctx.now(), days: retention.days, fs: ctx.tidyFs });
    return roundLines(round);
  } catch (error) {
    return [`tidy: stopped by an error (${error.message}); the round ends as usual`];
  }
}

/**
 * The backup at the end of a round (backup.mjs): its lines printed, its gate for the tidy, then
 * (unless `mirror` is false) the branch mirror. It never stops the worker; a round it could not
 * finish holds the tidy instead.
 */
export async function backupAfterRound(ctx, { mirror = true } = {}) {
  try {
    const { lines, gate } = await backupRound(ctx, { client: ctx.backupClient, rclone: ctx.backupRclone });
    for (const line of lines) ctx.stdout.write(`${line}\n`);
    await poolSyncAfterBackup(ctx);
    await scriptSyncAfterBackup(ctx, { quiet: !mirror });
    await driveOverviewAfterBackup(ctx, { quiet: !mirror });
    if (mirror) await branchMirrorAfterBackup(ctx);
    return gate;
  } catch (error) {
    ctx.stdout.write(`backup: stopped by an error (${error.message}); the tidy keeps every video on YouTube\n`);
    return { unknown: error.message };
  }
}

/**
 * The admin's topic pools read from Google Drive after the backup (pool-admin/sync.mjs; owner,
 * 2026-12-06), so the pools tab follows Drive within a round, or BACKUP_EVERY_MS in a long one.
 * Only where the backup's rclone file is set (the host's worker), or `ctx.poolSync` in the tests.
 * It only reads Drive and never stops the worker; a STOP file skips it like the backup.
 */
export async function poolSyncAfterBackup(ctx) {
  const round = ctx.poolSync ?? (ctx.env?.[CONFIG_ENV] ? syncRound : null);
  if (!round) return;
  try {
    if (stopRequested(resolveWorkBase({ env: ctx.env, root: ctx.root, home: ctx.home }))) return;
    const { lines } = await round(ctx);
    for (const line of lines) ctx.stdout.write(`${line}\n`);
  } catch (error) {
    ctx.stdout.write(`pool sync: stopped by an error (${error.message})\n`);
  }
}

/**
 * The admin's scripts tab read from Google Drive after the pools (script-admin/sync.mjs; owner,
 * 2026-12-24): every episode folder a conversation delivered with `vdrive push-episode`, listed at
 * most once an hour unless the owner asked. Under the same conditions as the pool sync, and like
 * it only reading Drive and never stopping the worker. `quiet` is the round that ends in an error:
 * the sync still runs and still reports to the site, which shows its result on /admin/videos, but
 * prints nothing, because a line between an owner-policy reason and the exit is what the deploy
 * check (host-verify.sh) reads as an error.
 */
export async function scriptSyncAfterBackup(ctx, { quiet = false } = {}) {
  const round = ctx.scriptSync ?? (ctx.env?.[CONFIG_ENV] ? scriptSyncRound : null);
  if (!round) return;
  try {
    if (stopRequested(resolveWorkBase({ env: ctx.env, root: ctx.root, home: ctx.home }))) return;
    const { lines } = await round(ctx);
    if (!quiet) for (const line of lines) ctx.stdout.write(`${line}\n`);
  } catch (error) {
    if (!quiet) ctx.stdout.write(`script sync: stopped by an error (${error.message})\n`);
  }
}

/**
 * /admin/drive read from Google Drive after the scripts (drive-admin/sync.mjs; owner, 2026-12-24):
 * the rule files and their change log, the index sheets and the nightly database dumps, at most
 * once an hour unless the owner asked. Under the same conditions as the script sync, `quiet`
 * included, and like it only reading Drive and never stopping the worker.
 */
export async function driveOverviewAfterBackup(ctx, { quiet = false } = {}) {
  const round = ctx.driveOverview ?? (ctx.env?.[CONFIG_ENV] ? driveOverviewRound : null);
  if (!round) return;
  try {
    if (stopRequested(resolveWorkBase({ env: ctx.env, root: ctx.root, home: ctx.home }))) return;
    const { lines } = await round(ctx);
    if (!quiet) for (const line of lines) ctx.stdout.write(`${line}\n`);
  } catch (error) {
    if (!quiet) ctx.stdout.write(`drive overview: stopped by an error (${error.message})\n`);
  }
}

/**
 * The AI dramas' transfer/* branches mirrored to Drive after the backup (branch-mirror.mjs), when
 * VIDEO_BRANCH_MIRROR is on. Its own lines; it never stops the worker and the tidy does not wait on it.
 */
export async function branchMirrorAfterBackup(ctx) {
  if (!mirrorOn(ctx.env)) return;
  try {
    const { lines } = await branchMirrorRound(ctx, { client: ctx.backupClient, rclone: ctx.branchMirrorRclone, git: ctx.branchMirrorGit });
    for (const line of lines) ctx.stdout.write(`${line}\n`);
  } catch (error) {
    ctx.stdout.write(`branch mirror: stopped by an error (${error.message})\n`);
  }
}

/**
 * The backup between units (BACKUP_EVERY_MS): a function the first lane calls before each unit
 * and each wait, which runs backupAfterRound once that long has passed since the round began or
 * the last backup ended, and never while one is still running. It says whether it ran one. A
 * video a lane is moving is off the site's backup list (backup.mjs), so the two do not meet.
 */
export function backupBetweenUnits(ctx, { every = BACKUP_EVERY_MS, stop = () => false } = {}) {
  let last = ctx.now().getTime();
  let running = false;
  return async () => {
    if (running || stop() || ctx.now().getTime() - last < every) return false;
    running = true;
    try {
      await backupAfterRound(ctx);
    } finally {
      running = false;
      last = ctx.now().getTime();
    }
    return true;
  };
}

/** `tidy [--dry-run] [--workdir D]`: one round of the tidy by hand, with what waits and why. */
async function tidy(args, ctx) {
  const { EXIT } = ctx;
  const values = parseArgs({ args, options: { "dry-run": { type: "boolean" }, workdir: { type: "string" } }, strict: true }).values;
  const dryRun = Boolean(values["dry-run"]);
  const retention = retentionFrom(ctx.env);
  if (retention.problem) {
    ctx.stderr.write(`${retention.problem}; nothing is cleared\n`);
    return EXIT.usage;
  }
  if (retention.off) {
    ctx.stdout.write(`${DAYS_ENV}=off: the tidy is switched off; nothing is cleared\n`);
    return EXIT.ok;
  }
  const where = tidyBase({ flag: values.workdir, env: ctx.env, root: ctx.root, home: ctx.home });
  if (where.refused) {
    ctx.stderr.write(`${where.refused}; nothing is cleared\n`);
    return EXIT.usage;
  }
  if (where.missing) {
    ctx.stdout.write(`${where.missing} does not exist; nothing to clear\n`);
    return EXIT.ok;
  }
  if (!dryRun && stopRequested(where.base)) {
    ctx.stdout.write("STOP found in the work base; nothing is cleared\n");
    return EXIT.ok;
  }
  let site;
  try {
    site = await automationClient(ctx).videos();
  } catch (error) {
    if (!(error instanceof AutomationError)) throw error;
    ctx.stderr.write(`the site's video list, which dates the videos on YouTube, could not be read: ${error.message}\n`);
    return error.who === "owner" ? EXIT.owner : EXIT.external;
  }
  // Judged only, nothing copied: a video Drive does not have yet keeps its files here too.
  const { gate } = await backupRound(ctx, { copy: false, client: ctx.backupClient });
  const round = tidyRound({ base: where.base, repos: repositories(ctx.root ?? ROOT), site, backup: gate, now: ctx.now(), days: retention.days, dryRun, fs: ctx.tidyFs });
  ctx.stdout.write(`work base ${where.base}; a finished video keeps its work files for ${retention.days} days\n`);
  for (const line of roundLines(round, { verbose: true })) ctx.stdout.write(`${line}\n`);
  return EXIT.ok;
}

/** `restore --slug S [--dry-run] [--workdir D]`: a video the host cleared, back from Drive (restore.mjs). */
async function restore(args, ctx) {
  const { EXIT } = ctx;
  const values = parseArgs({ args, options: { slug: { type: "string" }, "dry-run": { type: "boolean" }, workdir: { type: "string" } }, strict: true }).values;
  if (!values.slug) {
    ctx.stderr.write("restore needs --slug\n");
    return EXIT.usage;
  }
  const where = tidyBase({ flag: values.workdir, env: ctx.env, root: ctx.root, home: ctx.home });
  if (where.refused || where.missing) {
    ctx.stderr.write(`${where.refused ?? `${where.missing} does not exist`}; nothing is restored\n`);
    return EXIT.usage;
  }
  try {
    const { lines, ok } = await restoreVideo(ctx, { slug: values.slug, base: where.base, dryRun: Boolean(values["dry-run"]) });
    for (const line of lines) ctx.stdout.write(`${line}\n`);
    return ok ? EXIT.ok : EXIT.external;
  } catch (error) {
    ctx.stderr.write(`restore: ${error.message}\n`);
    return EXIT.external;
  }
}

/** `restyle --slug S [--dry-run]`: the narration retold in the storytelling register, or, dry, how far it keeps it now. */
async function restyle(args, ctx) {
  const { EXIT } = ctx;
  const values = parseArgs({ args, options: { slug: { type: "string" }, "dry-run": { type: "boolean" } }, strict: true }).values;
  if (!values.slug) throw new UsageError("restyle needs --slug");
  try {
    // The dry run reads files only, without a token; the live run needs the site's settings for the listener's prompt.
    const api = values["dry-run"] ? null : automationClient(ctx);
    const automation = new Automation(ctx, api, api ? await api.settings() : {});
    ctx.stdout.write(`${await automation.restyle(values.slug, { dryRun: Boolean(values["dry-run"]) })}\n`);
    return EXIT.ok;
  } catch (error) {
    if (!(error instanceof AutomationError)) throw error;
    ctx.stderr.write(`${error.message}\n`);
    return error.who === "owner" ? EXIT.owner : EXIT.external;
  }
}

// How many videos the worker moves at once: the rendering, the assembly and the model calls of
// each lane share the container's memory, so it stays small.
export const MAX_LANES = 3;

/**
 * What `auto` prints when the first lane finds nothing to do. A video waiting on its own
 * (flow.mjs defer, or a writer still running on the server; `deferred` is
 * Automation.deferredVideos(): [{ slug, until }]) does not wait on the owner: it is named with
 * the time it is tried again (the next round when `until` is null: only this run left it), so a
 * round that moved nothing because of a deferral does not read as one in which the owner is
 * awaited.
 */
export function idleLine(deferred = []) {
  if (!deferred.length) return "nothing to do now: every video waits on the owner, or the next draft is not due";
  const named = deferred.map(({ slug, until }) => `${slug} until ${until ?? "the next round"}`).join(", ");
  return `nothing to do now: ${deferred.length} deferred and tried again later (${named}); the other videos wait on the owner, or the next draft is not due`;
}

/** VIDEO_WORKER_LANES as a lane count: 1 when unset or unreadable, at most MAX_LANES. */
export function laneCount(env = {}) {
  const lanes = Number.parseInt(env.VIDEO_WORKER_LANES ?? "", 10);
  return Number.isInteger(lanes) && lanes >= 1 ? Math.min(lanes, MAX_LANES) : 1;
}

export async function run(command, args, ctx) {
  if (command === "tidy") return tidy(args, ctx);
  if (command === "restyle") return restyle(args, ctx);
  if (command === "restore") return restore(args, ctx);
  const { EXIT } = ctx;
  const values = parseArgs({ args, options: { once: { type: "boolean" } }, strict: true }).values;
  try {
    const api = automationClient(ctx);
    const settings = await api.settings();
    // The Shorts go by their own settings (shorts.mjs), before the tutorials' switch is read: first
    // while the library runs low, otherwise after the tutorials and the dramas.
    const shorts = new ShortsWorker(ctx, api, settings);
    const stopNow = () => stopRequested(resolveWorkBase({ env: ctx.env, root: ctx.root, home: ctx.home }));
    const low = stopNow() ? false : await shorts.low().catch((error) => {
      ctx.stdout.write(`shorts: could not tell how full the library is (${error.message}); the Shorts go after the other videos\n`);
      return false;
    });
    if (low) await shortsStep(shorts);
    // With the drafts off and the daily brief on, the round goes on for the briefs alone
    // (flow.mjs briefsOnly); with both off there is nothing for the lanes to do.
    if (!settings.enabled && !settings.daily_brief?.daily_brief_enabled) {
      if (!low && !stopNow()) await shortsStep(shorts);
      // The videos already on YouTube are copied to Drive whether or not new drafts are made.
      if (!stopNow()) await backupAfterRound(ctx);
      ctx.stdout.write("automatic drafts are off in the settings on /admin/videos; nothing to do\n");
      return EXIT.ok;
    }
    if (!settings.enabled) ctx.stdout.write("automatic drafts are off; only the daily news briefs are made this round\n");
    // Several lanes move different videos at once (VIDEO_WORKER_LANES, default 1); only the
    // first starts anything new, and a lane never picks a video another lane is moving, one
    // another lane set aside for this run (a deferral, flow.mjs defer), or one whose writer
    // another lane found still running on the server (pendingUntil: one lookup per round).
    const busy = new Set();
    const skipped = new Set();
    const pendingUntil = new Map();
    const lanes = Array.from({ length: laneCount(ctx.env) }, (_, index) => new Automation(ctx, api, settings, { busy, skipped, pendingUntil, secondary: index > 0 }));
    const [automation] = lanes;
    let stopped = false;
    const sleep = ctx.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    let slept = 0;
    const backupNow = backupBetweenUnits(ctx, { stop: () => stopRequested(automation.workBase) });
    const drive = async (lane, index) => {
      const tag = index ? `[lane ${index + 1}] ` : "";
      for (let unit = 0; unit < (values.once ? 1 : MAX_UNITS_PER_RUN); unit++) {
        if (stopRequested(lane.workBase)) {
          ctx.stdout.write(`${tag}STOP found; stopping between units\n`);
          stopped = true;
          break;
        }
        if (!index && !values.once) await backupNow();
        const done = await lane.step();
        if (!done) {
          // Only durable jobs left (pendingUntil): wait for them in this run rather than the next.
          const waiting = [...pendingUntil.keys()];
          if (!index && !values.once && waiting.length && slept + DURABLE_WAIT_MS <= MAX_RUN_WAIT_MS) {
            ctx.stdout.write(`waiting ${DURABLE_WAIT_MS / 1000} s for ${waiting.join(", ")} on the server, then looking again\n`);
            await sleep(DURABLE_WAIT_MS);
            slept += DURABLE_WAIT_MS;
            for (const slug of waiting) pendingUntil.delete(slug);
            // A wait moved nothing, so it is no unit: MAX_RUN_WAIT_MS bounds the run instead.
            unit -= 1;
            continue;
          }
          if (!index) ctx.stdout.write(`${idleLine(lane.deferredVideos())}\n`);
          break;
        }
        ctx.stdout.write(`${tag}${done}\n`);
        // Nothing could move for a reason that is everyone's: wait for the next round. A video's
        // own trouble only set that video aside, and the lane takes the next unit.
        if (lane.halted) break;
      }
    };
    await Promise.all(lanes.map(drive));
    if (!low && !stopped && !stopNow()) await shortsStep(shorts);
    // Once a round, after the units and whether or not any moved: the backup, then the tidy,
    // which keeps every video Drive does not have yet. A STOP file stops both.
    if (!stopped && !stopRequested(automation.workBase)) {
      const backup = await backupAfterRound(ctx);
      for (const line of tidyAfterRound(ctx, automation.site, backup)) ctx.stdout.write(`${line}\n`);
    }
    return EXIT.ok;
  } catch (error) {
    if (error instanceof AutomationError) ctx.stderr.write(`${error.message}\n`);
    // A round that ends in an error still copies to Drive: a stage that fails every round (a
    // prompt the site refused, 2026-10-21) must not hold every backup with it. backupRound reads
    // its own settings, skips on a STOP file and never throws. The tidy waits for a whole round.
    // The branch mirror waits for a round that ends normally: its lines would sit between the
    // owner-policy reason and the exit, which the deploy check (host-verify.sh) reads as an error.
    await backupAfterRound(ctx, { mirror: false });
    if (!(error instanceof AutomationError)) throw error;
    return error.who === "owner" ? EXIT.owner : EXIT.external;
  }
}
