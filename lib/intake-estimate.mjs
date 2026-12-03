import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";

// Illustrative uncached USD per million tokens, not a provider quotation.
// Sol/Luna standard-tier reference: local OpenAI model catalog, 2026-12-02.
export async function intakeEstimate(batch) {
  const dir = await realpath(batch);
  const { sessions } = JSON.parse(
    await readFile(join(dir, "manifest.json"), "utf8"),
  );
  if (!Array.isArray(sessions) || !sessions.length)
    throw Error("Expected a nonempty prepared intake batch.");
  const prompt = await readFile(
    new URL("../prompts/extract-takeaways.md", import.meta.url),
    "utf8",
  );
  let tokens = 0,
    extractInput = 0;
  for (const { sessionId, transcript } of sessions) {
    if (
      !/^[\w-]+$/.test(sessionId) ||
      transcript !== `${sessionId}.transcript.json`
    )
      throw Error("Expected a prepared intake transcript.");
    const path = join(dir, transcript);
    if ((await realpath(path)) !== path)
      throw Error("Expected a regular intake transcript, not a symlink.");
    const reviewed = JSON.stringify(
      JSON.parse(await readFile(path, "utf8")),
      null,
      2,
    );
    const t = Math.ceil(
      (Buffer.byteLength(reviewed) + Buffer.byteLength(prompt) + 1) / 4,
    );
    tokens += t;
    extractInput += (t * (t > 272000 ? 4 : 2)) / 1e6;
  }
  const n = sessions.length,
    claims = 2 * n,
    pairs = n > 1 ? 2 * claims : 0;
  const scenario =
    extractInput +
    (n * 600 * 10 +
      (claims + pairs) * (1500 * 0.1 + 100 * 0.5) +
      claims * 100 * 0.02) /
      1e6;
  return `Estimated batch cost: ~$${scenario.toFixed(3)} USD (illustrative, not a limit).\n${n} sessions · ~${tokens.toLocaleString("en-US")} extraction input tokens (~4 bytes/token incl. prompts): ~$${extractInput.toFixed(3)} input alone.\nScenario: 600 Sol output tokens/session, 2 takeaways/session, ${pairs} pair checks; 1,500 input + 100 output tokens/Luna call, 100 embedding tokens/takeaway.\nAssumed standard USD/M tokens: Sol $2/$10 input/output, Luna $0.10/$0.50, embeddings $0.02. Actual usage, reasoning, tiers and prices can differ.`;
}
