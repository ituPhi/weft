import { randomUUID } from "node:crypto";
import { lstat, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateTakeawayEmbeddings } from "../../dist/takeaway-search.js";
import { readModelConfig, resolveModelPlan } from "../model-config.mjs";
import {
  nominateCrossLinks,
  newClaims,
  readPriorClaims,
} from "../nominate-cross-links.mjs";
import { localOllama } from "../ollama-local.mjs";
import { extractTakeaways } from "./extract.mjs";
import { pinOllamaInference } from "./ollama.mjs";
import { classifyTakeaways } from "./classify.mjs";
import { judgeBatchRelationships } from "./relationships.mjs";
import { prepareReviewedRun, saveArtifact } from "./reviewed-run.mjs";

const nonempty = (value) => typeof value === "string" && !!value.trim();
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

function freshRunCommand(run, local, linkAgainst) {
  const base = dirname(run);
  const args = [
    process.execPath,
    ...(local
      ? []
      : [
          `--env-file-if-exists=${fileURLToPath(new URL("../../.env", import.meta.url))}`,
        ]),
    fileURLToPath(
      new URL("../../scripts/backfill-takeaways.mjs", import.meta.url),
    ),
    join(base, "manifest.json"),
    join(base, `run-${randomUUID()}`),
    "--approve",
    ...(local ? ["--local-only"] : []),
    ...(linkAgainst ? ["--link-against", resolve(linkAgainst)] : []),
  ];
  return args.map(shellQuote).join(" ");
}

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
  const reviewed = await prepareReviewedRun(manifestPath, runDirectory);
  const { run, project, inputs } = reviewed;
  // Reject existing runs before preflight; mkdir below still decides races.
  await lstat(run).then(
    () => {
      throw new Error(`EEXIST: Run directory already exists: ${run}`);
    },
    (error) => {
      if (error.code !== "ENOENT") throw error;
    },
  );
  const prior = linkAgainst
    ? await readPriorClaims(
        linkAgainst,
        project,
        new Set(inputs.map((i) => i.sessionId)),
      )
    : [];
  if (local) {
    const inferenceDigest = await pinOllamaInference(plan);
    await localOllama(
      plan.endpoint,
      plan.embeddings.model,
      "embedding",
    ).verify();
    plan = { ...plan, inferenceDigest };
  }

  await mkdir(run, { mode: 0o700 }); // Never reuse or overwrite a run.
  try {
    await reviewed.writeApprovalArtifacts();
    // Preflight may take time. Do not send a snapshot if review changed while waiting.
    await reviewed.verifyReview();
    return await processRun(reviewed, { plan, linkAgainst, prior, onProgress });
  } catch (error) {
    throw new Error(
      `${error.message}\nPartial run kept at: ${run}\nRe-review the inputs and confirm the destination before starting a fresh run. Nothing will be retried automatically.\n${freshRunCommand(run, local, linkAgainst)}`,
      { cause: error },
    );
  }
}

async function processRun(
  { run, project, inputs, verifyReview },
  { plan, linkAgainst, prior, onProgress },
) {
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
