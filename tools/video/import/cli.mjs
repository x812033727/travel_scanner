// `import`: a long video finished by another tool, sent to /admin/videos (import.mjs).
import path from "node:path";
import { parseArgs } from "node:util";

import { ToolMissing } from "../assemble/ffmpeg.mjs";
import { UsageError } from "../core/paths.mjs";
import { SiteError } from "../shorts/site.mjs";
import { drivePathProblem, importLanguages, importLong, importPublish, importSlug, recordVdrive } from "./import.mjs";

export async function run(_command, args, ctx) {
  const values = parseArgs({ args, options: { from: { type: "string" }, workdir: { type: "string" }, force: { type: "boolean" }, languages: { type: "boolean" }, publish: { type: "boolean" }, clips: { type: "string" }, recordings: { type: "string" }, edit: { type: "string" }, "drive-path": { type: "string" } }, strict: true }).values;
  if (!values.from) throw new UsageError("import needs --from DIR holding final.mp4 and meta.json (zh-TW.srt and thumbnail.png are optional); --languages then sends its description.<l>.txt, <l>.srt and dub.<l>.m4a; --publish, after the owner approved the cut, its upload package with the per-shot clips of <from>/clips or --clips DIR, and the line recordings and build data (cut/*.log, music/, first-frames/, edit*.json or --edit FILE) of the clips folder's workdir or --recordings DIR");
  if (values.languages && values.publish) throw new UsageError("--languages and --publish are two steps: send the languages first, then the package");
  if (values.clips !== undefined && !values.publish) throw new UsageError("--clips goes with --publish: the clips travel in the upload package");
  if (values.recordings !== undefined && !values.publish) throw new UsageError("--recordings goes with --publish: the recordings travel in the upload package");
  if (values.edit !== undefined && !values.publish) throw new UsageError("--edit goes with --publish: the edit table travels in the upload package");
  const drivePath = values["drive-path"];
  if (drivePath !== undefined && drivePathProblem(drivePath)) throw new UsageError(drivePathProblem(drivePath));
  const log = (line) => ctx.stdout.write(`${line}\n`);
  // After any of the three steps: the Drive folder vdrive push-episode filled, so the host's
  // backup skips this video instead of copying it again (import.mjs recordVdrive).
  const receipt = async () => {
    if (drivePath === undefined) return;
    const slug = importSlug(path.resolve(values.from));
    try {
      const view = await recordVdrive({ slug, drivePath, env: ctx.env, home: ctx.home });
      ctx.stdout.write(`${slug}: Drive copy recorded at ${view?.vdrive_path ?? drivePath}; the host backup skips it\n`);
    } catch (error) {
      // The import itself went through: say so, and how to send the receipt again.
      if (!(error instanceof SiteError)) throw error;
      ctx.stderr.write(`${slug}: imported, but the site did not take the Drive receipt (${error.message}); the host backup copies it as before until the same import is run again with --drive-path\n`);
    }
  };
  try {
    if (values.publish) {
      const result = await importPublish({ from: path.resolve(values.from), workdir: values.workdir, clips: values.clips === undefined ? null : path.resolve(values.clips), recordings: values.recordings === undefined ? null : path.resolve(values.recordings), edit: values.edit === undefined ? null : path.resolve(values.edit), env: ctx.env, home: ctx.home, log });
      if (result.missing?.length) ctx.stdout.write(`  build data not found (not backed up): ${result.missing.join(", ")}
`);
      for (const [part, locales] of Object.entries(result.skipped)) for (const [locale, why] of Object.entries(locales)) ctx.stdout.write(`  ${locale} ${part} skipped: ${why}\n`);
      ctx.stdout.write(`${result.slug}: on /admin/videos, the upload package ${result.status === "pending" ? "waits for the owner" : result.status}\n`);
      await receipt();
      return ctx.EXIT.ok;
    }
    if (values.languages) {
      const result = await importLanguages({ from: path.resolve(values.from), workdir: values.workdir, force: Boolean(values.force), env: ctx.env, home: ctx.home, log });
      if (result.missing.length) ctx.stdout.write(`  ticked on the panel, not in the folder (still working): ${result.missing.join(", ")}\n`);
      if (result.unticked.length) ctx.stdout.write(`  in the folder, not ticked (not sent): ${result.unticked.join(", ")}\n`);
      await receipt();
      return ctx.EXIT.ok;
    }
    const result = await importLong({
      from: path.resolve(values.from),
      workdir: values.workdir,
      env: ctx.env,
      home: ctx.home,
      force: Boolean(values.force),
      log,
    });
    for (const problem of result.problems) ctx.stdout.write(`  ${problem}\n`);
    ctx.stdout.write(`${result.slug}: on /admin/videos, the final cut ${result.status === "pending" ? "waits for the owner" : result.status}\n`);
    await receipt();
    return ctx.EXIT.ok;
  } catch (error) {
    if (error instanceof ToolMissing) {
      ctx.stderr.write(`${error.message}\n`);
      return ctx.EXIT.missing;
    }
    if (!(error instanceof SiteError)) throw error;
    ctx.stderr.write(`${error.message}\n`);
    return error.who === "owner" ? ctx.EXIT.owner : ctx.EXIT.external;
  }
}
