import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  approvedInputDigest,
  approvedInputDigestEnv,
} from "../lib/approved-input.mjs";
import { generateTakeawayEmbeddings } from "../dist/takeaway-search.js";
import {
  newClaims,
  nominateCrossLinks,
  readPriorClaims,
} from "../lib/nominate-cross-links.mjs";
import { loadReviewedSession, saveReviewLock } from "../lib/session-source.mjs";

const exec = promisify(execFile);
const nonempty = (value) => typeof value === "string" && !!value.trim();
const traverses = (path) => path.split(/[\\/]/).includes("..");
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const jsonBytes = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const saveBytes = (path, bytes) =>
  writeFile(path, bytes, {
    flag: "wx",
    mode: 0o600,
  });

const saveJson = (path, value) => saveBytes(path, jsonBytes(value));

async function stage(script, snapshotDigest, ...args) {
  try {
    const path = fileURLToPath(new URL(script, import.meta.url));
    const { stdout } = await exec(process.execPath, [path, ...args], {
      env:
        snapshotDigest === undefined
          ? process.env
          : { ...process.env, [approvedInputDigestEnv]: snapshotDigest },
    });
    return stdout;
  } catch (error) {
    throw new Error(
      `${script} failed: ${error.stderr?.trim() || error.message}`,
    );
  }
}

function reviewedTakeaways({ takeaways }, ids) {
  if (!Array.isArray(takeaways) || takeaways.length > 3)
    throw new Error("Expected zero to three Sol takeaways.");
  return takeaways.map(({ text, evidence, entities, openQuestions }) => {
    if (
      !nonempty(text) ||
      !Array.isArray(evidence) ||
      !evidence.length ||
      !evidence.every((id) => ids.has(id)) ||
      ![entities, openQuestions].every(
        (list) => Array.isArray(list) && list.every(nonempty),
      )
    )
      throw new Error("Invalid Sol takeaway or missing reviewed evidence.");
    return { text, evidence, entities, openQuestions };
  });
}

async function main() {
  const [manifestArg, runArg, approval, flag, dbArg, ...extra] =
    process.argv.slice(2);
  if (
    !manifestArg ||
    !runArg ||
    approval !== "--approve" ||
    extra.length ||
    (flag !== undefined &&
      (flag !== "--link-against" || !nonempty(dbArg) || dbArg.startsWith("--")))
  )
    throw new Error(
      "Usage: node scripts/backfill-takeaways.mjs <manifest.json> <new-run-directory> --approve [--link-against <db>] (approve processing and embedding of new reviewed inputs; prior evidence requires separate approval)",
    );
  if (!process.env.OPENAI_API_KEY)
    throw new Error("Set OPENAI_API_KEY before running backfill.");
  if (traverses(manifestArg) || traverses(runArg))
    throw new Error("Paths must not contain parent traversal.");
  const manifestFile = resolve(manifestArg);
  if (
    basename(manifestFile) !== "manifest.json" ||
    !(await lstat(manifestFile)).isFile()
  )
    throw new Error("Expected a regular batch file named manifest.json.");
  const base = await realpath(dirname(manifestFile));
  const runPath = resolve(runArg);
  if ((await realpath(dirname(runPath))) !== base)
    throw new Error(
      "Run directory must be directly in the manifest directory.",
    );
  const run = join(base, basename(runPath));
  const { project, sessions } = await readJson(join(base, "manifest.json"));
  if (!nonempty(project) || !Array.isArray(sessions) || !sessions.length)
    throw new Error("Expected a project and at least one reviewed session.");

  // Check the entire set before sending any transcript to a provider.
  const seen = new Set();
  const inputs = [];
  for (const session of sessions) {
    const { sessionId, transcript } = session;
    if (
      typeof sessionId !== "string" ||
      !/^[\w-]+$/.test(sessionId) ||
      sessionId.startsWith("after-links-") ||
      [...seen].some(
        (id) => id.startsWith(sessionId) || sessionId.startsWith(id),
      )
    )
      throw new Error("Invalid or ambiguous session ID.");
    seen.add(sessionId);
    if (!nonempty(transcript) || !transcript.endsWith(".transcript.json"))
      throw new Error(`Invalid reviewed transcript path for ${sessionId}.`);
    const reviewed = await loadReviewedSession(base, project, session);
    const { blocks, digest } = reviewed;
    const directory = join(run, sessionId);
    const snapshot = jsonBytes(blocks);
    inputs.push({
      sessionId,
      reviewed,
      directory,
      transcriptFile: join(directory, "approved.transcript.json"),
      snapshot,
      snapshotDigest: approvedInputDigest(snapshot),
      digest,
      ids: new Set(blocks.map((turn) => turn.id)),
    });
  }

  const prior = dbArg ? await readPriorClaims(dbArg, project, seen) : [];
  const current = [];

  // Non-recursive mkdir reserves a new run; never resume or overwrite an old one.
  await mkdir(run, { mode: 0o700 });
  await saveReviewLock(
    run,
    sessions,
    inputs.map((input) => input.digest),
  );
  for (const { directory, transcriptFile, snapshot } of inputs) {
    await mkdir(directory, { mode: 0o700 });
    await saveBytes(transcriptFile, snapshot);
  }
  // Each model stage checks the exact bytes it reads against the in-memory seal.
  for (const { directory, transcriptFile, snapshotDigest, ids } of inputs) {
    const extracted = JSON.parse(
      await stage("./extract-takeaways.mjs", snapshotDigest, transcriptFile),
    );
    const takeaways = reviewedTakeaways(extracted, ids);
    await saveJson(join(directory, "takeaways.json"), { takeaways });
  }
  for (const {
    sessionId,
    reviewed,
    directory,
    transcriptFile,
    snapshotDigest,
  } of inputs) {
    const classified = JSON.parse(
      await stage(
        "./classify-takeaways.mjs",
        snapshotDigest,
        join(directory, "takeaways.json"),
        transcriptFile,
      ),
    );
    await saveJson(join(directory, "classified.json"), classified);
    await saveJson(join(directory, "result.json"), classified);
    // Only the approved extraction's takeaway texts go to the embeddings API.
    const embeddings = await generateTakeawayEmbeddings(
      classified.takeaways.map(({ text }) => text),
    );
    await saveJson(join(directory, "embeddings.json"), { embeddings });
    if (dbArg)
      current.push(
        ...newClaims(sessionId, reviewed, classified.takeaways, embeddings),
      );
  }
  const packet = dbArg && nominateCrossLinks(project, current, prior);
  if (packet) {
    await saveJson(join(run, "cross-link-candidates.json"), packet);
    if (!packet.candidates.length) {
      await saveJson(join(run, "cross-links.json"), { project, checks: [] });
    }
  }
  await stage("./test-session-relationships.mjs", undefined, run);
  if (packet?.candidates.length) {
    console.log(
      `Review ${join(run, "cross-link-candidates.json")} before approving upload of its exact takeaway and cited evidence text to Luna.`,
    );
    console.log(
      `Then run: node scripts/judge-cross-links.mjs '${run.replaceAll("'", "'\\''")}' --approve`,
    );
    return;
  }
  console.log(
    `Backfill complete: ${run}. Review the artifacts before importing separately.`,
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
