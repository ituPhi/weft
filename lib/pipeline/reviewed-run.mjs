import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { approvedInputDigest, readApprovedInput } from "../approved-input.mjs";
import {
  loadReviewedBatch,
  loadReviewedSession,
  saveReviewLock,
} from "../session-source.mjs";

const nonempty = (value) => typeof value === "string" && !!value.trim();
const traverses = (path) => path.split(/[\\/]/).includes("..");
const jsonBytes = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const writeNew = (path, bytes) =>
  writeFile(path, bytes, { flag: "wx", mode: 0o600 });
export const saveArtifact = (path, value) => writeNew(path, jsonBytes(value));

// Inspect the entire batch before creating the run or contacting a provider.
export async function prepareReviewedRun(manifestPath, runDirectory) {
  if (traverses(manifestPath) || traverses(runDirectory))
    throw new Error("Paths must not contain parent traversal.");
  const manifestFile = resolve(manifestPath);
  if (
    basename(manifestFile) !== "manifest.json" ||
    !(await lstat(manifestFile)).isFile()
  )
    throw new Error("Expected a regular batch file named manifest.json.");
  const base = await realpath(dirname(manifestFile));
  if ((await realpath(dirname(resolve(runDirectory)))) !== base)
    throw new Error(
      "Run directory must be directly in the manifest directory.",
    );
  const run = join(base, basename(resolve(runDirectory)));
  const { project, sessions } = JSON.parse(
    await readFile(manifestFile, "utf8"),
  );
  if (!nonempty(project) || !Array.isArray(sessions) || !sessions.length)
    throw new Error("Expected a project and at least one reviewed session.");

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
    const directory = join(run, sessionId);
    const snapshot = jsonBytes(reviewed.blocks);
    const seal = approvedInputDigest(snapshot);
    const file = join(directory, "approved.transcript.json");
    inputs.push({
      sessionId,
      reviewed,
      directory,
      readApprovedText: () => readApprovedInput(file, seal),
    });
  }

  async function writeApprovalArtifacts() {
    await saveReviewLock(
      run,
      sessions,
      inputs.map(({ reviewed }) => reviewed.digest),
    );
    for (const { directory, reviewed } of inputs) {
      await mkdir(directory, { mode: 0o700 });
      await saveArtifact(
        join(directory, "approved.transcript.json"),
        reviewed.blocks,
      );
    }
  }
  // Detect changes to the source, manifest, or review lock. Processing still
  // reads and verifies the pinned snapshots rather than the mutable originals.
  async function verifyReview() {
    const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
    const latest = await loadReviewedBatch(run, manifest);
    if (
      manifest.project !== project ||
      latest.size !== inputs.length ||
      inputs.some(
        ({ sessionId, reviewed }) =>
          latest.get(sessionId)?.digest !== reviewed.digest,
      )
    )
      throw new Error("Approved review changed during processing.");
  }
  return { run, project, inputs, writeApprovalArtifacts, verifyReview };
}
