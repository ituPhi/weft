import { join } from "node:path";
import { generateTakeawayEmbeddings } from "../../dist/takeaway-search.js";
import { readModelConfig, resolveModelPlan } from "../model-config.mjs";
import {
  nominateCrossLinks,
  newClaims,
  readPriorClaims,
} from "../nominate-cross-links.mjs";
import { extractTakeaways } from "./extract.mjs";
import { pinOllamaInference } from "./ollama.mjs";
import { classifyTakeaways } from "./classify.mjs";
import { judgeBatchRelationships } from "./relationships.mjs";
import { prepareReviewedRun, saveArtifact } from "./reviewed-run.mjs";

const nonempty = (value) => typeof value === "string" && !!value.trim();

function citedTakeaways({ takeaways }, blocks) {
  const ids = new Set(blocks.map(({ id }) => id));
  if (!Array.isArray(takeaways) || takeaways.length > 3)
    throw new Error("Expected zero to three takeaways.");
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
      throw new Error("Invalid takeaway or missing reviewed evidence.");
    return { text, evidence, entities, openQuestions };
  });
}

async function extractSession(input, plan) {
  try {
    const extracted = await extractTakeaways(
      await input.readApprovedText(),
      plan,
    );
    const claims = citedTakeaways(extracted, input.reviewed.blocks);
    await saveArtifact(join(input.directory, "takeaways.json"), {
      takeaways: claims,
    });
    return claims;
  } catch (error) {
    throw new Error(`extract failed for ${input.sessionId}: ${error.message}`, {
      cause: error,
    });
  }
}

async function classifySession(input, claims, plan) {
  try {
    const transcript = JSON.parse(await input.readApprovedText());
    const { takeaways, debug } = await classifyTakeaways(
      claims,
      transcript,
      plan,
    );
    await saveArtifact(
      join(input.directory, "takeaways.json.debug.json"),
      debug,
    );
    await saveArtifact(join(input.directory, "classified.json"), { takeaways });
    await saveArtifact(join(input.directory, "result.json"), { takeaways });
    return takeaways;
  } catch (error) {
    throw new Error(
      `classify failed for ${input.sessionId}: ${error.message}`,
      { cause: error },
    );
  }
}

// Process approved evidence into a private review directory. Never import it here.
export async function processReviewedBatch({
  manifestPath,
  runDirectory,
  approved,
  linkAgainst,
  onProgress,
  plan,
}) {
  if (approved !== true) throw new Error("Explicit upload approval required.");
  if (plan === undefined) {
    plan = resolveModelPlan(readModelConfig(), "process");
  } else {
    const { profile, provider, endpoint, inference, embeddings } = plan;
    plan = resolveModelPlan(
      {
        activeProfile: profile,
        profiles: { [profile]: { provider, endpoint, inference, embeddings } },
      },
      "process",
    );
  }
  const local = plan.provider === "ollama";
  if (local && linkAgainst !== undefined)
    throw new Error("Ollama does not support linkAgainst.");
  if (!local && !process.env.OPENAI_API_KEY)
    throw new Error("Set OPENAI_API_KEY before running backfill.");
  onProgress?.("Approval received. Checking reviewed inputs locally…");
  const { run, project, inputs, verifyReview } = await prepareReviewedRun(
    manifestPath,
    runDirectory,
  );
  const prior = linkAgainst
    ? await readPriorClaims(
        linkAgainst,
        project,
        new Set(inputs.map((i) => i.sessionId)),
      )
    : [];
  if (local)
    plan = { ...plan, inferenceDigest: await pinOllamaInference(plan) };
  await saveArtifact(join(run, "model-plan.json"), plan);

  // Finish and validate every extraction before classifying any session.
  const extracted = new Map();
  for (const [index, input] of inputs.entries()) {
    onProgress?.(
      `Extracting takeaways · session ${index + 1}/${inputs.length}…`,
    );
    extracted.set(input.sessionId, await extractSession(input, plan));
  }

  const sessions = [];
  const current = [];
  for (const [index, input] of inputs.entries()) {
    onProgress?.(
      `Classifying and embedding · session ${index + 1}/${inputs.length}…`,
    );
    const { sessionId, directory, reviewed } = input;
    const takeaways = await classifySession(
      input,
      extracted.get(sessionId),
      plan,
    );
    const embeddings = await generateTakeawayEmbeddings(
      takeaways.map(({ text }) => text),
      plan,
    );
    await saveArtifact(join(directory, "embeddings.json"), { embeddings });
    sessions.push({ sessionId, reviewed, takeaways, embeddings });
    if (linkAgainst)
      current.push(...newClaims(sessionId, reviewed, takeaways, embeddings));
  }

  let pendingCrossLinks = 0;
  if (linkAgainst) {
    const packet = nominateCrossLinks(project, current, prior);
    await saveArtifact(join(run, "cross-link-candidates.json"), packet);
    pendingCrossLinks = packet.candidates.length;
    if (!pendingCrossLinks)
      await saveArtifact(join(run, "cross-links.json"), {
        project,
        checks: [],
      });
  }
  await verifyReview();
  const relationships = await judgeBatchRelationships({
    run,
    sessions,
    onProgress,
    plan,
  });
  await saveArtifact(join(run, "relationships.json"), relationships);
  return { run, pendingCrossLinks };
}
