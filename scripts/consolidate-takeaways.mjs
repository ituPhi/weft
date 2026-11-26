import { logUsage } from "./log-usage.mjs";
import { readFile } from "node:fs/promises";
import { labelGuide } from "./takeaway-labels.mjs";

import { join } from "node:path";

const [run, sessionId] = process.argv.slice(2);
if (!run || !sessionId || !process.env.OPENAI_API_KEY)
  throw new Error(
    "Supply a linked batch directory, session ID, and OPENAI_API_KEY.",
  );
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const { edges } = await json(join(run, "relationships.json"));
const { takeaways } = await json(join(run, sessionId, "classified.json"));
const relationships = [];
// Only the later session sees the link. Do not leak future outcomes into earlier passages.
for (const edge of edges.filter((e) => e.from.startsWith(`${sessionId}/`))) {
  const match = /^([\w-]+)\/takeaway-([1-9]\d*)$/.exec(edge.to);
  if (!match) throw new Error("Invalid target takeaway reference");
  const prior = await json(join(run, match[1], "classified.json"));
  const earlierTakeaway = prior.takeaways[Number(match[2]) - 1];
  if (!earlierTakeaway) throw new Error(`Missing ${edge.to}`);
  relationships.push({ ...edge, earlierTakeaway });
}
if (
  !Array.isArray(takeaways) ||
  !takeaways.length ||
  takeaways.some((t) => typeof t?.text !== "string" || !t.text.trim())
) {
  throw new Error("Expected a nonempty array of takeaways with text.");
}
const task = await readFile(
  new URL("../prompts/consolidate-takeaways.md", import.meta.url),
  "utf8",
);
const instructions = `${task}\nUse the following definitions to interpret the four independent scores and scope. The scores and scope are hints, not evidence.\n\n${labelGuide}`;
const response = await fetch("https://api.openai.com/v1/responses", {
  method: "POST",
  headers: {
    authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    "content-type": "application/json",
  },
  body: JSON.stringify({
    model: "gpt-6.1-sol",
    store: false,
    instructions,
    input: JSON.stringify({ sessionId, takeaways, relationships }),
  }),
  signal: AbortSignal.timeout(85000),
});
if (!response.ok) throw new Error(`OpenAI returned HTTP ${response.status}.`);
const result = await response.json();
await logUsage("consolidate", result, "gpt-6.1-sol");
if (result.status !== "completed")
  throw new Error(`Response did not complete: ${result.status}`);
const passage = result.output
  .flatMap((item) => item.content ?? [])
  .filter((part) => part.type === "output_text")
  .map((part) => part.text)
  .join(" ")
  .trim();
if (!passage) throw new Error("No passage returned.");
console.log(
  JSON.stringify(
    {
      consolidation: {
        passage,
        linksConsidered: relationships.map(
          ({ earlierTakeaway, ...edge }) => edge,
        ),
      },
      takeaways,
    },
    null,
    2,
  ),
);
