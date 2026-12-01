import { readApprovedInput } from "../lib/approved-input.mjs";
import { logUsage } from "./log-usage.mjs";
import { readFile } from "node:fs/promises";

// Only send a prepared transcript that the caller has reviewed, not raw session JSONL.
const [file] = process.argv.slice(2);
if (!file?.endsWith(".transcript.json"))
  throw new Error("Expected a reviewed .transcript.json file.");
if (!process.env.OPENAI_API_KEY)
  throw new Error("Set OPENAI_API_KEY before running extraction.");
const input = await readApprovedInput(file);
const instructions = await readFile(
  new URL("../prompts/extract-takeaways.md", import.meta.url),
  "utf8",
);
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
    input,
  }),
  signal: AbortSignal.timeout(85000),
});
if (!response.ok) throw new Error(`OpenAI returned HTTP ${response.status}.`);
const result = await response.json();
await logUsage("extract", result, "gpt-6.1-sol");
if (result.status !== "completed")
  throw new Error(`Response did not complete: ${result.status}`);
const text = result.output
  .flatMap((item) => item.content ?? [])
  .filter((part) => part.type === "output_text")
  .map((part) => part.text)
  .join("\n");
if (!text) throw new Error("No takeaway text returned.");
const extracted = JSON.parse(text);
if (!Array.isArray(extracted?.takeaways))
  throw new Error("Expected takeaways.");
for (const takeaway of extracted.takeaways) {
  for (const field of ["entities", "openQuestions"]) {
    if (
      !Array.isArray(takeaway?.[field]) ||
      takeaway[field].some((item) => typeof item !== "string" || !item.trim())
    ) {
      throw new Error(
        `Expected takeaway.${field} to be a list of nonempty strings.`,
      );
    }
  }
}
console.log(JSON.stringify(extracted, null, 2));
