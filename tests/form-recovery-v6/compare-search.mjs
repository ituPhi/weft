// Explicit opt-in experiment: only the three synthetic Juniper takeaways and
// the question below may be sent. Rebuild and import the fixture to a new DB first.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Connection, Database } from "@ladybugdb/core";
import { createTakeawaySearch } from "../../dist/takeaway-search.js";
const [path, manifestPath] = process.argv.slice(2);
const { project, sessions } = JSON.parse(await readFile(manifestPath, "utf8"));
assert.equal(sessions.length, 3);
const question = "Did anonymous applicants lose their progress?";
const db = new Database(path, 0, true, true);
const conn = new Connection(db);
let rows;
try {
  const result = await conn.query(
    "MATCH (s:Session)-[:HAS_TAKEAWAY]->(t:Takeaway)-[:CITES]->(e:Entry) RETURN s.id AS sid,t.id AS id,t.text AS text,e.text AS evidence",
  );
  try {
    rows = await result.getAll();
  } finally {
    result.close();
  }
} finally {
  await conn.close();
  await db.close();
}
const ids = sessions.map((s) => `${s.sessionId}/takeaway-1`);
assert.deepEqual([...new Set(rows.map((r) => r.id))].sort(), [...ids].sort());
assert.ok(
  rows.some(
    (r) =>
      r.id === ids[2] && r.evidence.includes("All my answers were still there"),
  ),
);
const texts = new Map(rows.map((r) => [r.id, r.text]));
const terms = ["anonymous", "applicants", "lose", "progress"];
const keyword = [...texts]
  .map(([id, text]) => ({
    id,
    score: terms.filter((term) => text.toLowerCase().includes(term)).length,
  }))
  .filter((x) => x.score > 0)
  .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
  .slice(0, 3);
const search = createTakeawaySearch(path);
console.log("Index:", await search.indexTakeaways(ids));
const result = await search.searchTakeaways({ project, query: question });
console.log(
  JSON.stringify(
    {
      question,
      expected: ids[2],
      keyword,
      semantic: result.hits.slice(0, 3),
      coverage: [result.indexed, result.total],
    },
    null,
    2,
  ),
);
