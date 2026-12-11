import { readFile } from "node:fs/promises";
import { logUsage } from "../log-usage.mjs";
import { assertHostedOnly } from "../model-config.mjs";
import { ollamaJson } from "./ollama.mjs";

const stringList = { type: "array", items: { type: "string", minLength: 1 } };
const extractionSchema = {
  type: "object",
  required: ["takeaways"],
  properties: {
    takeaways: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        required: ["text", "evidence", "entities", "openQuestions"],
        properties: {
          text: { type: "string", minLength: 1 },
          evidence: { ...stringList, minItems: 1 },
          entities: stringList,
          openQuestions: stringList,
        },
      },
    },
  },
};

// The caller must supply reviewed transcript text, never raw session data.
export async function extractTakeaways(
  approvedText,
  plan = assertHostedOnly("Standalone takeaway extraction"),
) {
  const instructions = await readFile(
    new URL("../../prompts/extract-takeaways.md", import.meta.url),
    "utf8",
  );
  const extracted =
    plan.provider === "ollama"
      ? await ollamaJson(plan, instructions, approvedText, extractionSchema)
      : await extractWithOpenAI(instructions, approvedText, plan);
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
  return extracted;
}

async function extractWithOpenAI(instructions, approvedText, plan) {
  const model = plan.inference.extractModel;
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
      input: approvedText,
    }),
    signal: AbortSignal.timeout(85000),
  });
  if (!response.ok) throw new Error(`OpenAI returned HTTP ${response.status}.`);
  const result = await response.json();
  await logUsage("extract", result, model);
  if (result.status !== "completed")
    throw new Error(`Response did not complete: ${result.status}`);
  const text = result.output
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text")
    .map((part) => part.text)
    .join("\n");
  if (!text) throw new Error("No takeaway text returned.");
  return JSON.parse(text);
}
