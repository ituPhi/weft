import { readApprovedInput } from "../lib/approved-input.mjs";
import { assertHostedOnly } from "../lib/model-config.mjs";
import { extractTakeaways } from "../lib/pipeline/extract.mjs";

// Only send a prepared transcript that the caller has reviewed, not raw session JSONL.
const [file] = process.argv.slice(2);
if (!file?.endsWith(".transcript.json"))
  throw new Error("Expected a reviewed .transcript.json file.");
const plan = assertHostedOnly("Standalone takeaway extraction");
if (!process.env.OPENAI_API_KEY)
  throw new Error("Set OPENAI_API_KEY before running extraction.");
const input = await readApprovedInput(file);
const extracted = await extractTakeaways(input, plan);
console.log(JSON.stringify(extracted, null, 2));
