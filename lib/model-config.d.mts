export const hostedEmbedding: "text-embedding-3-small";
export const hostedInferenceDefaults: Readonly<{
  extractModel: string;
  decisionModel: string;
}>;

type ModelPlanBase = {
  endpoint: string;
  embeddings: { model: string };
  profile: string;
};

export type ModelPlan = Readonly<
  ModelPlanBase &
    (
      | {
          provider: "openai";
          inference: { extractModel: string; decisionModel: string };
        }
      | {
          provider: "ollama";
          inference: { model: string; contextTokens: number };
        }
    )
>;

export function readModelConfig(): unknown;
export function resolveModelPlan(
  config: unknown,
  operation: "process" | "search",
): ModelPlan;
export function showModelConfig(config?: unknown): string;
export function assertHostedOnly(
  operation: string,
  config?: unknown,
): Extract<ModelPlan, { provider: "openai" }>;
