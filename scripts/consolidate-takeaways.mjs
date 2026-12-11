import { logUsage } from "./log-usage.mjs";
import { readFile } from "node:fs/promises";
import { labelGuide } from "./takeaway-labels.mjs";

import { dirname, join } from "node:path";
import { assertHostedOnly } from "../lib/model-config.mjs";
import { eligiblePairs } from "./eligible-pairs.mjs";

const [run, sessionId] = process.argv.slice(2);
if (!run || !sessionId)
  throw new Error("Supply a linked batch directory and session ID.");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const { edges, nominations } = await json(join(run, "relationships.json"));
const { takeaways } = await json(join(run, sessionId, "classified.json"));
const relationships = [];
// A historical passage may only consult earlier evidence. The graph itself
// is retrospective: semantic nominations are never restricted by time.
const outgoing = edges.filter((edge) => edge.from.startsWith(`${sessionId}/`));
let historicalPairs;
if (outgoing.length && nominations) {
  const manifest = await json(join(dirname(run), "manifest.json"));
  historicalPairs = new Set(
    (await eligiblePairs(run, manifest)).map(
      ([a, i, b, j]) => `${b}/takeaway-${j}:${a}/takeaway-${i}`,
    ),
  );
}
for (const edge of outgoing) {
  if (historicalPairs && !historicalPairs.has(`${edge.from}:${edge.to}`))
    continue;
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
const { extractModel: model } = assertHostedOnly(
  "Standalone takeaway consolidation",
).inference;
if (!process.env.OPENAI_API_KEY)
  throw new Error("Set OPENAI_API_KEY before consolidating takeaways.");
const response = await fetch("https://api.openai.com/v1/responses", {
  method: "POST",
  headers: {
    authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    "content-type": "application/json",
  },
  body: JSON.stringify({
    model,
    store: false,
    instructions,
    input: JSON.stringify({ sessionId, takeaways, relationships }),
  }),
  signal: AbortSignal.timeout(85000),
});
if (!response.ok) throw new Error(`OpenAI returned HTTP ${response.status}.`);
const result = await response.json();
await logUsage("consolidate", result, model);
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
