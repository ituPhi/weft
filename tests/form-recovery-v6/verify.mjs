import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Connection, Database } from "@ladybugdb/core";
const [path, manifestPath] = process.argv.slice(2);
const { sessions } = JSON.parse(await readFile(manifestPath, "utf8"));
const [question, distractor, answer] = sessions.map((s) => s.sessionId);
const db = new Database(path, 0, true, true);
const conn = new Connection(db);
async function rows(sql) {
  const result = await conn.query(sql);
  try {
    return await result.getAll();
  } finally {
    result.close();
  }
}
try {
  const ids = await rows("MATCH (s:Session) RETURN s.id AS id");
  assert.deepEqual(
    ids.map((s) => s.id).sort(),
    [question, distractor, answer].sort(),
  );
  const edges = await rows(
    "MATCH (a:Session)-[:HAS_TAKEAWAY]->(t:Takeaway)-[r]->(u:Takeaway)<-[:HAS_TAKEAWAY]-(b:Session) RETURN a.id AS src, label(r) AS relation, b.id AS dst",
  );
  console.log("Observed edges:", edges);
  assert.deepEqual(edges, [
    { src: answer, relation: "ANSWERS", dst: question },
  ]);
  const evidence = await rows(
    "MATCH (source:Entry)<-[:CITES]-(a:Takeaway)-[:ANSWERS]->(q:Takeaway)-[:CITES]->(target:Entry) RETURN source.text AS answerText, target.text AS questionText",
  );
  assert.ok(
    evidence.some(
      (row) =>
        row.answerText.includes("All my answers were still there") &&
        row.questionText.includes("We have not tested this"),
    ),
  );
  console.log(
    "Verified: C answers A with both original citations; B stays unlinked.",
  );
} finally {
  await conn.close();
  await db.close();
}
