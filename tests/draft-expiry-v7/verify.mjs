import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Database, Connection } from "@ladybugdb/core";
const [path, manifest] = process.argv.slice(2);
const ids = JSON.parse(await readFile(manifest, "utf8")).sessions.map(
  (s) => s.sessionId,
);
const db = new Database(path, 0, true, true);
const c = new Connection(db);
try {
  const result = await c.query(
    "MATCH (later:Entry)<-[:CITES]-(a:Takeaway)-[r]->(b:Takeaway)-[:CITES]->(earlier:Entry) RETURN later.sessionId AS src, label(r) AS relation, earlier.sessionId AS dst, later.text AS source, earlier.text AS target",
  );
  const rows = await result.getAll();
  result.close();
  const corrections = rows.filter((r) => r.relation === "CORRECTS");
  console.log("Observed relations:", [
    ...new Set(
      rows.map(
        (r) => `${ids.indexOf(r.src)} ${r.relation} ${ids.indexOf(r.dst)}`,
      ),
    ),
  ]);
  assert.ok(
    corrections.some(
      (r) =>
        r.src === ids[1] &&
        r.dst === ids[0] &&
        r.source.includes("30 days, not 7") &&
        r.target.includes("expire after 7 days"),
    ),
    "Expected B CORRECTS A with both user citations",
  );
  assert.ok(
    !corrections.some((r) => r.src === ids[2] && r.dst === ids[1]),
    "Release 2 must not correct the accurate release 1 finding",
  );
} finally {
  await c.close();
  await db.close();
}
