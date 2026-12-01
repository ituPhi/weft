// The only harness-specific step in a reviewed batch: turn a native timeline
// into ordered evidence. Paths and raw source metadata never go to a provider.
import { createHash } from "node:crypto";
import {
  lstat,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { readOpenCodeSession } from "./opencode-session.mjs";
import { readPiSession } from "./pi-source.mjs";

// A reader returns {nativeSessionId, cwd, startedAt, entries}. Entries are
// in native timeline order, through the requested inclusive endpoint. Each
// has a stable id, timestamp, role, origin and allowlisted review blocks.
const formats = new Map([
  ["pi-jsonl-v1", { read: readPiSession, prefix: "" }], // preserve existing graph IDs
  ["opencode-export-v1", { read: readOpenCodeSession, prefix: "opencode-" }],
]);

function adapter(format = "pi-jsonl-v1") {
  const source = formats.get(format);
  if (!source) throw new Error(`Unsupported session source format: ${format}`);
  return source;
}

export function readSession(path, format, through) {
  return adapter(format).read(path, through);
}

// Reviewers may omit whole blocks, keep a verbatim excerpt, or replace
// omitted spans with [redacted]. A newly written claim is not source evidence.
function redaction(text, source) {
  if (typeof text !== "string" || !text.trim()) return false;
  let offset = 0;
  for (const span of text.split("[redacted]")) {
    if (!span) continue;
    const next = source.indexOf(span, offset);
    if (next < 0) return false;
    offset = next + span.length;
  }
  return true;
}

function matches(block, original, pi, archivedOrigin) {
  // Never forward extra fields, even if the raw session happened to contain them.
  if (block.id !== original.id) return false;
  const keys = Object.keys(block);
  return (
    keys.every((k) => Object.hasOwn(original, k)) &&
    Object.entries(original).every(([key, value]) => {
      if (value === undefined) return block[key] === undefined;
      if (key === "origin" && pi) {
        // Pi reviews predate origin labels. Either manifest spelling may read them.
        if (!Object.hasOwn(block, key)) return true;
        if (
          archivedOrigin &&
          value === "unknown" &&
          ["new", "inherited"].includes(block.origin)
        )
          return true;
      }
      return key === "text"
        ? redaction(block.text, value)
        : block[key] === value;
    })
  );
}

export async function loadReviewedSession(
  base,
  project,
  session,
  archive = false,
) {
  const { path, format, transcript, sessionId } = session;
  if (
    typeof sessionId !== "string" ||
    !/^[\w-]+$/.test(sessionId) ||
    sessionId.startsWith("after-links-")
  )
    throw new Error("Invalid session ID.");
  if (
    typeof path !== "string" ||
    !isAbsolute(path) ||
    path.split(/[\\/]/).includes("..")
  )
    throw new Error(`Expected an absolute source path for ${sessionId}.`);
  if (
    typeof transcript !== "string" ||
    !transcript ||
    isAbsolute(transcript) ||
    transcript.includes("\\") ||
    transcript.split("/").includes("..")
  )
    throw new Error(`Invalid reviewed transcript path for ${sessionId}.`);
  const file = join(await realpath(base), transcript);
  if ((await realpath(file)) !== file || !(await lstat(file)).isFile())
    throw new Error(`Expected a regular reviewed transcript for ${sessionId}.`);
  const blocks = JSON.parse(await readFile(file, "utf8"));
  if (
    !Array.isArray(blocks) ||
    !blocks.length ||
    !blocks.every((b) => b && typeof b.id === "string" && b.id.length)
  )
    throw new Error(`Invalid or empty reviewed transcript: ${sessionId}.`);
  const through =
    session.through === undefined ? blocks.at(-1).id : session.through;
  if (typeof through !== "string" || !through)
    throw new Error("Invalid reviewed endpoint.");
  const source = adapter(format);
  const { nativeSessionId, cwd, startedAt, entries, missingParent } =
    await source.read(path, through);
  if (sessionId !== source.prefix + nativeSessionId || project !== cwd)
    throw new Error(`Session identity or checkout mismatch: ${sessionId}`);

  // The approved blocks must be a subsequence of this particular timeline.
  // Filter the source index, never refill redacted or omitted reviewed text.
  const retained = [];
  let i = 0;
  for (const entry of entries) {
    const before = i;
    for (const original of entry.blocks) {
      if (
        i < blocks.length &&
        matches(
          blocks[i],
          original,
          source.read === readPiSession,
          archive && missingParent,
        )
      )
        i++;
    }
    if (i !== before) retained.push(entry);
  }
  if (i !== blocks.length)
    throw new Error(
      `Reviewed transcript does not match source at entry ${blocks[i].id} (${sessionId}).`,
    );
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        format ?? "pi-jsonl-v1",
        sessionId,
        cwd,
        startedAt,
        through,
        retained,
        blocks,
      ]),
    )
    .digest("hex");
  return {
    cwd,
    startedAt,
    blocks,
    entries: retained.map(({ id, timestamp, role }) => ({
      id,
      timestamp,
      role,
    })),
    digest,
  };
}

function lockContents(sessions, digests) {
  return {
    version: 1,
    sessions: sessions.map(({ sessionId }, i) => ({
      sessionId,
      digest: digests[i],
    })),
  };
}

export function saveReviewLock(run, sessions, digests) {
  return writeFile(
    join(run, "review-lock.json"),
    `${JSON.stringify(lockContents(sessions, digests), null, 2)}\n`,
    { flag: "wx", mode: 0o600 },
  );
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    return false;
  }
}

export async function hasApprovalArtifacts(run) {
  if (await exists(join(run, "review-lock.json"))) return true;
  // Inspect the run, not the manifest: it may no longer list approved sessions.
  for (const entry of await readdir(run, { withFileTypes: true })) {
    if (
      (entry.isDirectory() || entry.isSymbolicLink()) &&
      (await exists(join(run, entry.name, "approved.transcript.json")))
    )
      return true;
  }
  return false;
}

async function verifyReviewLock(run, sessions, digests) {
  let saved;
  try {
    saved = await readFile(join(run, "review-lock.json"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    // Manual/legacy runs have no approval snapshots. If snapshots remain,
    // don't quietly downgrade an approved run to an unpinned manual import.
    if (await hasApprovalArtifacts(run))
      throw new Error("Missing review lock for approved backfill.");
    return;
  }
  if (
    JSON.stringify(JSON.parse(saved)) !==
    JSON.stringify(lockContents(sessions, digests))
  )
    throw new Error(
      "Approved review changed since backfill; review again and start a new run.",
    );
}

export async function loadReviewedBatch(
  run,
  manifest,
  { legacyImport = false } = {},
) {
  const archive = legacyImport && !(await hasApprovalArtifacts(run));
  if (
    !Array.isArray(manifest.sessions) ||
    !manifest.sessions.length ||
    typeof manifest.project !== "string" ||
    !isAbsolute(manifest.project)
  )
    throw new Error("Expected a checkout and at least one reviewed session.");
  const reviewed = new Map();
  for (const session of manifest.sessions) {
    if (reviewed.has(session.sessionId))
      throw new Error("Duplicate session ID.");
    reviewed.set(
      session.sessionId,
      await loadReviewedSession(
        dirname(run),
        manifest.project,
        session,
        archive,
      ),
    );
  }
  await verifyReviewLock(
    run,
    manifest.sessions,
    Array.from(reviewed.values(), (x) => x.digest),
  );
  return reviewed;
}
