import { readApprovedInput } from "../lib/approved-input.mjs";
import { readFile, writeFile } from "node:fs/promises";
import { assertHostedOnly } from "../lib/model-config.mjs";
import { classifyTakeaways } from "../lib/pipeline/classify.mjs";

const [takeawaysFile, transcriptFile] = process.argv.slice(2);
if (!takeawaysFile || !transcriptFile) {
  throw new Error("Pass the takeaways JSON and reviewed transcript JSON.");
}
const { takeaways } = JSON.parse(await readFile(takeawaysFile, "utf8"));
const transcript = JSON.parse(await readApprovedInput(transcriptFile));
let plan;
if (takeaways.length) {
  plan = assertHostedOnly("Standalone takeaway classification");
  if (!process.env.OPENAI_API_KEY)
    throw new Error("Set OPENAI_API_KEY before running classification.");
}
const { takeaways: classified, debug } = await classifyTakeaways(
  takeaways,
  transcript,
  plan,
);
await writeFile(`${takeawaysFile}.debug.json`, JSON.stringify(debug, null, 2), {
  mode: 0o600,
});
console.log(JSON.stringify({ takeaways: classified }, null, 2));
