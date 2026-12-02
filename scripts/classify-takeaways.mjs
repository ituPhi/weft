import { readApprovedInput } from "../lib/approved-input.mjs";
import { readFile, writeFile } from "node:fs/promises";
import { classifyTakeaways } from "../lib/pipeline/classify.mjs";

const [takeawaysFile, transcriptFile] = process.argv.slice(2);
if (!takeawaysFile || !transcriptFile || !process.env.OPENAI_API_KEY) {
  throw new Error(
    "Set OPENAI_API_KEY and pass the takeaways JSON and reviewed transcript JSON.",
  );
}
const { takeaways } = JSON.parse(await readFile(takeawaysFile, "utf8"));
const transcript = JSON.parse(await readApprovedInput(transcriptFile));
const { takeaways: classified, debug } = await classifyTakeaways(
  takeaways,
  transcript,
);
await writeFile(`${takeawaysFile}.debug.json`, JSON.stringify(debug, null, 2), {
  mode: 0o600,
});
console.log(JSON.stringify({ takeaways: classified }, null, 2));
