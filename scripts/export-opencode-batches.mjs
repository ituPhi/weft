#!/usr/bin/env node
// Offline export only: no provider, database, capture server or credentials needed.
import { spawnSync } from "node:child_process";
import { mkdir, open, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { readSession } from "../lib/session-source.mjs";

const usage =
  "Usage: node scripts/export-opencode-batches.mjs PROJECT NEW_OUTPUT [--batch-size N] [--limit N] [--dry-run]";
const format = "opencode-export-v1";
const save = (path, value) =>
  writeFile(path, `${JSON.stringify(value, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
function positive(value, name) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Error(`Expected a positive integer for --${name}.`);
  return Number(value);
}
function opencode(project, args, stdout = "pipe") {
  const result = spawnSync("opencode", [...args, "--pure"], {
    cwd: project,
    encoding: "utf8",
    stdio: ["ignore", stdout, "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `opencode ${args.slice(0, 2).join(" ")} failed (${result.signal ?? result.status}).`,
    );
  return result.stdout;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "batch-size": { type: "string", default: "10" },
      limit: { type: "string" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 2) throw new Error(usage);
  const batchSize = positive(values["batch-size"], "batch-size");
  const limit =
    values.limit === undefined ? Infinity : positive(values.limit, "limit");
  const project = await realpath(resolve(positionals[0]));
  const output = resolve(positionals[1]);
  // OpenCode limits its listing by default and can list other worktrees in the
  // same repo. Request the full root listing, then apply our checkout and limit.
  const listing = opencode(project, [
    "session",
    "list",
    "--format",
    "json",
    "--max-count",
    String(Number.MAX_SAFE_INTEGER),
  ]).trim();
  const rows = listing ? JSON.parse(listing) : []; // empty stdout means no sessions on 1.18.27
  if (
    !Array.isArray(rows) ||
    !rows.every((row) => typeof row?.directory === "string")
  )
    throw new Error(
      "Invalid OpenCode session listing: expected checkout directories.",
    );
  const ids = [
    ...new Set(
      rows.filter((row) => row.directory === project).map((row) => row.id),
    ),
  ].slice(0, limit);
  if (ids.some((id) => typeof id !== "string" || !/^ses_[\w-]+$/.test(id)))
    throw new Error("Invalid OpenCode session ID in listing.");
  if (!ids.length) {
    console.log(`No listed OpenCode sessions for ${project}.`);
    return;
  }
  if (values["dry-run"]) {
    console.log(
      `${ids.length} selected from ${project} (at most ${batchSize} per batch):\n${ids.join("\n")}`,
    );
    return;
  }
  await mkdir(dirname(output), { recursive: true, mode: 0o700 });
  await mkdir(output, { mode: 0o700 }); // refuse to overwrite prior exports or reviews
  for (let i = 0; i < ids.length; i += batchSize) {
    const dir = join(
      output,
      `batch-${String(1 + i / batchSize).padStart(3, "0")}`,
    );
    await mkdir(dir, { mode: 0o700 });
    const sessions = [];
    try {
      for (const id of ids.slice(i, i + batchSize)) {
        const path = join(dir, `${id}.export.json`);
        const file = await open(path, "wx", 0o600);
        try {
          opencode(project, ["export", id], file.fd);
        } finally {
          await file.close();
        }
        const source = await readSession(path, format);
        if (source.nativeSessionId !== id || source.cwd !== project)
          throw new Error(`Export identity or checkout changed: ${id}.`);
        const blocks = source.entries.flatMap((entry) => entry.blocks);
        if (!blocks.length) {
          await rm(path);
          console.log(`Skipped ${id}: no reviewable evidence.`);
          continue;
        }
        const transcript = `${id}.transcript.json`;
        await save(join(dir, transcript), blocks);
        sessions.push({
          format,
          sessionId: `opencode-${id}`,
          path,
          transcript,
          through: blocks.at(-1).id,
        });
      }
      if (!sessions.length) {
        await rm(dir, { recursive: true });
        continue;
      }
      await save(join(dir, "manifest.json"), { project, sessions });
      console.log(
        `${sessions.length} ready for review: ${join(dir, "manifest.json")}`,
      );
    } catch (error) {
      await rm(dir, { recursive: true, force: true }); // completed earlier batches stay intact
      throw error;
    }
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
