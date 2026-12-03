import { join } from "node:path";
import { generateTakeawayEmbeddings } from "../../dist/takeaway-search.js";
import {
  nominateCrossLinks,
  newClaims,
  readPriorClaims,
} from "../nominate-cross-links.mjs";
import { extractTakeaways } from "./extract.mjs";
import { classifyTakeaways } from "./classify.mjs";
import { judgeBatchRelationships } from "./relationships.mjs";
import { prepareReviewedRun, saveArtifact } from "./reviewed-run.mjs";

const nonempty = (value) => typeof value === "string" && !!value.trim();

function citedTakeaways({ takeaways }, blocks) {
  const ids = new Set(blocks.map(({ id }) => id));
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

async function extractSession(input) {
  try {
    const extracted = await extractTakeaways(await input.readApprovedText());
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

async function classifySession(input, claims) {
  try {
    const transcript = JSON.parse(await input.readApprovedText());
    const { takeaways, debug } = await classifyTakeaways(claims, transcript);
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
}) {
  if (approved !== true) throw new Error("Explicit upload approval required.");
  if (!process.env.OPENAI_API_KEY)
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

  // Finish and validate every extraction before classifying any session.
  const extracted = new Map();
  for (const [index, input] of inputs.entries()) {
    onProgress?.(
      `Extracting takeaways · session ${index + 1}/${inputs.length}…`,
    );
    extracted.set(input.sessionId, await extractSession(input));
  }

  const sessions = [];
  const current = [];
  for (const [index, input] of inputs.entries()) {
    onProgress?.(
      `Classifying and embedding · session ${index + 1}/${inputs.length}…`,
    );
    const { sessionId, directory, reviewed } = input;
    const takeaways = await classifySession(input, extracted.get(sessionId));
    const embeddings = await generateTakeawayEmbeddings(
      takeaways.map(({ text }) => text),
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
  });
  await saveArtifact(join(run, "relationships.json"), relationships);
  return { run, pendingCrossLinks };
}
