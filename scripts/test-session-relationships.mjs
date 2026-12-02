// Cases: [earlier session prefix, takeaway number, later prefix, number, expected label].
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  judgeBatchRelationships,
  judgeRelationshipCases,
  relationshipEndpoint,
} from "../lib/pipeline/relationships.mjs";
import {
  hasApprovalArtifacts,
  loadReviewedBatch,
} from "../lib/session-source.mjs";
import { readClassifiedBatch } from "./eligible-pairs.mjs";

const [run, casesFile] = process.argv.slice(2);
if (!run || !process.env.OPENAI_API_KEY)
  throw new Error(
    "Supply a batch run directory, and OPENAI_API_KEY. Optionally pass a cases file for a targeted replay.",
  );
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const manifest = await json(join(dirname(run), "manifest.json"));

// Transcript-only, hand-labeled regression cases predate source manifests.
const transcriptOnly =
  casesFile && manifest.sessions.every((s) => !s.path && !s.format);
if (transcriptOnly && (await hasApprovalArtifacts(run)))
  throw new Error("Transcript-only replay cannot use an approved run.");
const reviewed = transcriptOnly
  ? undefined
  : await loadReviewedBatch(run, manifest);

function splitRef(ref) {
  const match = /^([\w-]+)\/takeaway-([1-9]\d*)$/.exec(ref);
  if (!match) throw Error(`Invalid candidate reference: ${ref}`);
  return [match[1], Number(match[2])];
}
async function replayCases(input) {
  const cases = Array.isArray(input)
    ? input
    : input.decisions.flatMap(({ later, earlier }) =>
        earlier.map((ref) => [...splitRef(ref), ...splitRef(later)]),
      );
  const endpoints = new Map();
  return judgeRelationshipCases({
    run,
    cases,
    async endpoint(prefix, position) {
      if (
        typeof prefix !== "string" ||
        !/^[\w-]+$/.test(prefix) ||
        !Number.isSafeInteger(position) ||
        position < 1
      )
        throw new Error(`Invalid endpoint: ${prefix}/takeaway-${position}`);
      const matches = manifest.sessions.filter((s) =>
        s.sessionId.startsWith(prefix),
      );
      if (matches.length !== 1) throw new Error(`Unresolved session ${prefix}`);
      const { sessionId, transcript } = matches[0];
      const ref = `${sessionId}/takeaway-${position}`;
      if (!endpoints.has(ref)) {
        const { takeaways } = await json(
          join(run, sessionId, "classified.json"),
        );
        const claim = Array.isArray(takeaways)
          ? takeaways[position - 1]
          : undefined;
        const turns = reviewed
          ? reviewed.get(sessionId).blocks
          : await json(join(dirname(run), transcript));
        endpoints.set(ref, relationshipEndpoint(ref, claim, turns));
      }
      return endpoints.get(ref);
    },
  });
}

async function readEmbeddedBatch() {
  const sessions = await readClassifiedBatch(run, reviewed);
  for (const session of sessions) {
    const { sessionId, takeaways } = session;
    if (!Array.isArray(takeaways))
      throw new Error(`Invalid takeaways: ${sessionId}`);
    const path = join(run, sessionId, "embeddings.json");
    try {
      const { embeddings } = await json(path);
      if (!Array.isArray(embeddings) || embeddings.length !== takeaways.length)
        throw new Error(`Expected ${takeaways.length} embedding records.`);
      session.embeddings = embeddings;
    } catch (error) {
      if (error.code === "ENOENT" && takeaways.length === 0) {
        session.embeddings = [];
        continue;
      }
      throw new Error(`Cannot load ${path}: ${error.message}`, {
        cause: error,
      });
    }
  }
  return sessions;
}

const result = casesFile
  ? await replayCases(await json(casesFile))
  : await judgeBatchRelationships({
      run,
      sessions: await readEmbeddedBatch(),
    });
const file = join(run, "relationships.json");
await writeFile(file, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
console.log(
  `${file}: ${result.checks.length} judgments, ${result.edges.length} supported links`,
);
