import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readModelConfig, resolveModelPlan } from "../lib/model-config.mjs";

export function processingPlan({ localOnly = false } = {}) {
  const plan = resolveModelPlan(readModelConfig(), "process");
  if (localOnly && plan.provider !== "ollama")
    throw new Error(
      "Local-only approval requires an active Ollama profile. Nothing was processed.",
    );
  return plan;
}

export function processingDestination(plan) {
  const models =
    plan.provider === "ollama"
      ? [plan.inference.model]
      : [plan.inference.extractModel, plan.inference.decisionModel];
  return `${plan.profile}: ${plan.endpoint} · ${[...models, plan.embeddings.model].join(", ")}`;
}

// Both CLI entry points pass the plan selected before approval, never a profile name to resolve again.
export async function processApprovedDirectory(dir, plan) {
  if (plan.provider === "openai" && !process.env.OPENAI_API_KEY) {
    try {
      process.loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const { processReviewedBatch } = await import(
    "../lib/pipeline/process-batch.mjs"
  );
  const { run } = await processReviewedBatch({
    manifestPath: join(dir, "manifest.json"),
    runDirectory: join(dir, "run-01"),
    plan,
    approved: true,
    onProgress: (message) => console.error(message),
  });
  console.log(
    `Processing complete: ${run}\nReview the results before importing. Nothing was imported.`,
  );
  return run;
}
