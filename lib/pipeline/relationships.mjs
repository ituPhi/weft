import { basename } from "node:path";
import {
  cosineSimilarity,
  validateTakeawayEmbedding,
} from "../../dist/takeaway-search.js";
import {
  judgeSemanticPair,
  judgeTakeawayRelation,
} from "../judge-takeaway-relation.mjs";
import { assertHostedOnly, hostedInferenceDefaults } from "../model-config.mjs";
import { takeawayRelationTypes } from "../takeaway-relations.mjs";

function isEligibleEarlier(earlier, later) {
  return earlier.sessionId !== later.sessionId && earlier.end < later.start;
}

// [earlier session, takeaway number, later session, takeaway number].
export function pairWindows(claims) {
  const pairs = [];
  for (const later of claims) {
    for (const earlier of claims) {
      if (isEligibleEarlier(earlier, later)) {
        pairs.push([
          earlier.sessionId,
          earlier.position,
          later.sessionId,
          later.position,
        ]);
      }
    }
  }
  return pairs;
}

const nonempty = (value) => typeof value === "string" && !!value.trim();

export function citationWindows(sessions) {
  const claims = [];
  for (const {
    sessionId,
    reviewed: { entries },
    takeaways,
  } of sessions) {
    if (!Array.isArray(takeaways))
      throw new Error(`Invalid takeaways: ${sessionId}`);
    const times = new Map(
      entries.map(({ id, timestamp }) => [id, Date.parse(timestamp)]),
    );
    for (const [index, claim] of takeaways.entries()) {
      const cited = Array.isArray(claim?.evidence)
        ? claim.evidence.map((id) => times.get(id))
        : [];
      if (!cited.length || !cited.every(Number.isFinite))
        throw new Error(
          `Invalid citation time: ${sessionId}/takeaway-${index + 1}`,
        );
      claims.push({
        sessionId,
        position: index + 1,
        start: Math.min(...cited),
        end: Math.max(...cited),
      });
    }
  }
  return claims;
}

function isEvidenceTurn(turn) {
  if (turn.role === "toolResult")
    return turn.status === "returned" || turn.status === "error";
  if (turn.role !== "user" && turn.role !== "assistant") return false;
  return nonempty(turn.text) || nonempty(turn.tool);
}

export function relationshipEndpoint(ref, claim, turns) {
  if (!nonempty(claim?.text)) throw new Error(`Missing takeaway text: ${ref}`);
  if (
    !Array.isArray(claim.evidence) ||
    !claim.evidence.length ||
    claim.evidence.some((id) => !nonempty(id))
  )
    throw new Error(`Invalid evidence references: ${ref}`);
  if (!Array.isArray(turns)) throw new Error(`Invalid transcript: ${ref}`);
  const citedIds = new Set(claim.evidence);
  const evidence = turns.filter((turn) => citedIds.has(turn?.id));
  if (new Set(evidence.map((turn) => turn.id)).size !== citedIds.size)
    throw new Error(`Broken evidence reference: ${ref}`);
  if (!evidence.every(isEvidenceTurn))
    throw new Error(`Invalid cited turn: ${ref}`);
  return {
    ref,
    text: claim.text,
    entities: claim.entities,
    openQuestions: claim.openQuestions,
    evidence,
  };
}

export async function judgeRelationshipCases({ run, cases, endpoint, plan }) {
  // Resolve and validate the entire packet before making any model calls.
  const pairs = [];
  for (const [a, i, b, j, expected] of cases) {
    pairs.push({ A: await endpoint(a, i), B: await endpoint(b, j), expected });
  }
  return judgePairs(run, pairs, plan);
}

function judgeProvenance(plan) {
  if (plan?.provider === "ollama")
    return {
      provider: plan.provider,
      profile: plan.profile,
      model: plan.inference.model,
      ...(plan.inferenceDigest !== undefined && {
        inferenceDigest: plan.inferenceDigest,
      }),
    };
  return { model: (plan?.inference ?? hostedInferenceDefaults).decisionModel };
}

async function judgePairs(run, pairs, plan) {
  if (!plan && pairs.length)
    plan = assertHostedOnly("Takeaway relationship judgments");
  const edges = [],
    checks = [];
  for (const { A, B, expected } of pairs) {
    const { relation, probabilities, confidence } = await judgeTakeawayRelation(
      A,
      B,
      plan,
    );
    const edge = {
      from: B.ref,
      relation,
      to: A.ref,
      ...(probabilities !== undefined && { probabilities }),
    };
    checks.push({
      ...edge,
      ...(expected === undefined ? {} : { expected }),
      ...(confidence !== undefined && { confidence }),
    });
    if (Object.hasOwn(takeawayRelationTypes, relation)) edges.push(edge);
  }
  return { run: basename(run), ...judgeProvenance(plan), edges, checks };
}

const compareRef = (a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0);

export function prepareSemanticBatch(sessions) {
  const sessionIds = new Set();
  const embeddingModels = new Set();
  // Validate the whole batch before ranking, including unpaired takeaways.
  const candidates = sessions
    .flatMap(({ sessionId, reviewed, takeaways, embeddings }) => {
      if (sessionIds.has(sessionId)) throw new Error("Duplicate session ID.");
      sessionIds.add(sessionId);
      if (!Array.isArray(takeaways))
        throw new Error(`Invalid takeaways: ${sessionId}`);
      if (
        !Array.isArray(embeddings ?? []) ||
        (embeddings?.length ?? 0) !== takeaways.length
      )
        throw new Error(`Expected one embedding per takeaway: ${sessionId}`);
      return takeaways.map((claim, index) => {
        const ref = `${sessionId}/takeaway-${index + 1}`;
        const endpoint = relationshipEndpoint(ref, claim, reviewed?.blocks);
        const { embedding, embeddingModel } = validateTakeawayEmbedding(
          claim.text,
          embeddings[index],
        );
        embeddingModels.add(embeddingModel);
        return { sessionId, ref, endpoint, embedding };
      });
    })
    .sort(compareRef);
  if (embeddingModels.size > 1)
    throw new Error(
      "Cannot compare relationship candidates across embedding spaces.",
    );

  const pairs = [];
  const nominations = [];
  const seen = new Set();
  for (const from of candidates) {
    const ranked = candidates
      .filter((to) => to.sessionId !== from.sessionId)
      .map((to) => ({
        to,
        similarity: cosineSimilarity(from.embedding, to.embedding),
      }))
      .sort((a, b) => b.similarity - a.similarity || compareRef(a.to, b.to));
    for (const { to, similarity } of ranked.slice(0, 3)) {
      nominations.push({ from: from.ref, to: to.ref, similarity });
      const [A, B] = compareRef(from, to) < 0 ? [from, to] : [to, from];
      const key = JSON.stringify([A.ref, B.ref]);
      if (seen.has(key)) continue;
      seen.add(key);
      // Similarity is a local ranking signal, not evidence for the judge.
      pairs.push({ A: A.endpoint, B: B.endpoint });
    }
  }
  return { nominations, pairs };
}

export async function judgeBatchRelationships({
  run,
  sessions,
  onProgress,
  plan,
}) {
  const { nominations, pairs } = prepareSemanticBatch(sessions);
  if (!plan && pairs.length)
    plan = assertHostedOnly("Takeaway relationship judgments");
  const edges = [];
  const checks = [];
  if (!pairs.length) onProgress?.("No relationship candidates to check.");
  for (const [index, { A, B }] of pairs.entries()) {
    onProgress?.(`Checking relationships · pair ${index + 1}/${pairs.length}…`);
    const { relation, direction, probabilities, confidence } =
      await judgeSemanticPair(A, B, plan);
    const supported = Object.hasOwn(takeawayRelationTypes, relation);
    const symmetric = relation === "conflicts_with" || relation === "repeats";
    const orientation = !supported
      ? {}
      : direction === "b_to_a"
        ? { from: B.ref, to: A.ref }
        : direction === "a_to_b" || (symmetric && direction === "undetermined")
          ? { from: A.ref, to: B.ref }
          : {};
    const edge = {
      ...orientation,
      relation,
      ...(probabilities !== undefined && { probabilities }),
    };
    checks.push({
      a: A.ref,
      b: B.ref,
      ...edge,
      direction,
      ...(confidence !== undefined && { confidence }),
    });
    if (orientation.from) edges.push(edge);
  }
  return {
    run: basename(run),
    ...judgeProvenance(plan),
    nominations,
    edges,
    checks,
  };
}
