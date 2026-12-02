// Cases: [earlier session prefix, takeaway number, later prefix, number, expected label].
import { readFile, writeFile } from "node:fs/promises";
import {
  hasApprovalArtifacts,
  loadReviewedBatch,
} from "../lib/session-source.mjs";
import { eligiblePairs } from "./eligible-pairs.mjs";
import { basename, dirname, join } from "node:path";
import { takeawayRelationTypes } from "../lib/takeaway-relations.mjs";
import { judgeTakeawayRelation } from "../lib/judge-takeaway-relation.mjs";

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
const input = casesFile
  ? await json(casesFile)
  : await eligiblePairs(run, manifest, reviewed);
function splitRef(ref) {
  const match = /^([\w-]+)\/takeaway-([1-9]\d*)$/.exec(ref);
  if (!match) throw Error(`Invalid candidate reference: ${ref}`);
  return [match[1], Number(match[2])];
}
// Keep hand-labeled regression cases; discovered pairs carry no expected answer.
const cases = Array.isArray(input)
  ? input
  : input.decisions.flatMap(({ later, earlier }) =>
      earlier.map((ref) => [...splitRef(ref), ...splitRef(later)]),
    );
const nonempty = (value) => typeof value === "string" && !!value.trim();
function isEvidenceTurn(turn) {
  if (turn.role === "toolResult")
    return turn.status === "returned" || turn.status === "error";
  if (turn.role !== "user" && turn.role !== "assistant") return false;
  return nonempty(turn.text) || nonempty(turn.tool);
}
const endpoints = new Map();
async function endpoint(prefix, position) {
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
  if (endpoints.has(ref)) return endpoints.get(ref);
  const { takeaways } = await json(join(run, sessionId, "classified.json"));
  const claim = Array.isArray(takeaways) ? takeaways[position - 1] : undefined;
  if (!nonempty(claim?.text)) throw new Error(`Missing takeaway text: ${ref}`);
  if (
    !Array.isArray(claim.evidence) ||
    !claim.evidence.length ||
    claim.evidence.some((id) => !nonempty(id))
  )
    throw new Error(`Invalid evidence references: ${ref}`);
  const turns = reviewed
    ? reviewed.get(sessionId).blocks
    : await json(join(dirname(run), transcript));
  if (!Array.isArray(turns)) throw new Error(`Invalid transcript: ${ref}`);
  const citedIds = new Set(claim.evidence);
  const evidence = turns.filter((turn) => citedIds.has(turn?.id));
  if (new Set(evidence.map((turn) => turn.id)).size !== citedIds.size)
    throw new Error(`Broken evidence reference: ${ref}`);
  if (!evidence.every(isEvidenceTurn))
    throw new Error(`Invalid cited turn: ${ref}`);
  const endpoint = {
    ref,
    text: claim.text,
    entities: claim.entities,
    openQuestions: claim.openQuestions,
    evidence,
  };
  endpoints.set(ref, endpoint);
  return endpoint;
}
// Validate the whole batch before sending any cited turns to the judge.
const pairs = [];
for (const [a, i, b, j, expected] of cases) {
  pairs.push({
    A: await endpoint(a, i),
    B: await endpoint(b, j),
    expected,
  });
}
const checks = [],
  edges = [];
for (const { A, B, expected } of pairs) {
  const { relation, probabilities, confidence } = await judgeTakeawayRelation(
    A,
    B,
  );
  const edge = { from: B.ref, relation, to: A.ref, probabilities };
  checks.push({ ...edge, expected, confidence });
  if (Object.hasOwn(takeawayRelationTypes, relation)) edges.push(edge);
}
const file = join(run, "relationships.json");
await writeFile(
  file,
  `${JSON.stringify(
    { run: basename(run), model: "gpt-6-luna", edges, checks },
    null,
    2,
  )}\n`,
  { mode: 0o600 },
);
console.log(
  `${file}: ${checks.length} judgments, ${edges.length} supported links`,
);
