import { readFile } from "node:fs/promises";

import {
  assertHostedOnly,
  readModelConfig,
  resolveModelPlan,
} from "../lib/model-config.mjs";
import { requireRepoMemory } from "../lib/repo-memory.mjs";

const args = process.argv.slice(2);
if (args.length !== 1 && args.length !== 2) {
  throw new Error(
    "Usage: node scripts/index-takeaways.mjs [db-file] <approved-ids.json>",
  );
}

const approvedIdsPath = args.at(-1);
const dbPath =
  args.length === 2
    ? args[0]
    : process.env.WEFT_DB_PATH ||
      (await requireRepoMemory(process.cwd())).dbPath;
const ids = JSON.parse(await readFile(approvedIdsPath, "utf8"));
if (
  !Array.isArray(ids) ||
  ids.length === 0 ||
  ids.some((id) => typeof id !== "string" || !id.trim())
) {
  throw new Error("Expected a non-empty JSON array of approved takeaway IDs.");
}

const config = readModelConfig();
await assertHostedOnly("Standalone takeaway indexing", config);
const plan = resolveModelPlan(config, "search");
const { createTakeawaySearch } = await import("../dist/takeaway-search.js");
const result = await createTakeawaySearch(dbPath, plan).indexTakeaways(ids);
console.log(JSON.stringify(result));
