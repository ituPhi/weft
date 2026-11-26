import { readFile } from "node:fs/promises";

const [dbPath, approvedIdsPath, ...extra] = process.argv.slice(2);
if (!dbPath || !approvedIdsPath || extra.length) {
  throw new Error(
    "Usage: node scripts/index-takeaways.mjs <db-file> <approved-ids.json>",
  );
}

const ids = JSON.parse(await readFile(approvedIdsPath, "utf8"));
if (
  !Array.isArray(ids) ||
  ids.length === 0 ||
  ids.some((id) => typeof id !== "string" || !id.trim())
) {
  throw new Error("Expected a non-empty JSON array of approved takeaway IDs.");
}

const { createTakeawaySearch } = await import("../dist/takeaway-search.js");
const result = await createTakeawaySearch(dbPath).indexTakeaways(ids);
console.log(JSON.stringify(result));
