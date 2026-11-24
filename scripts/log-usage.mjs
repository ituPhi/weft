import { appendFile } from "node:fs/promises";

// Optional per-run ledger: never log inputs, outputs, or credentials.
export async function logUsage(stage, response, fallbackModel) {
  if (!process.env.WEFT_USAGE_LOG) return;
  const record = {
    stage,
    model: response.model ?? fallbackModel,
    id: response.id,
    tier: response.service_tier,
    usage: response.usage,
  };
  await appendFile(process.env.WEFT_USAGE_LOG, `${JSON.stringify(record)}\n`, {
    mode: 0o600,
  });
}
