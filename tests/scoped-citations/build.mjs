// Seed a new schema-v7 DB with other-project citations BEFORE importing Juniper.
// Expected agent trace: semantic search -> citation query limited to returned IDs.
import { access } from "node:fs/promises";
import { Database, Connection } from "@ladybugdb/core";
import { ensureSchema } from "../../dist/schema.js";
const [path] = process.argv.slice(2);
if (!path) throw Error("Supply a fresh scratch DB path");
await access(path).then(
  () => {
    throw Error("Refusing to overwrite");
  },
  (e) => {
    if (e.code !== "ENOENT") throw e;
  },
);
const db = new Database(path),
  conn = new Connection(db);
try {
  await ensureSchema(conn);
  for (let i = 0; i < 32; i++) {
    const text =
      i % 2
        ? "Visitor applications did not survive a browser restart."
        : "Application review status was reset during migration.";
    const result = await conn.query(
      `CREATE (s:Session {id:'other-${i}', project:'/synthetic/other-project'}), (t:Takeaway {id:'other-${i}/takeaway-1',text:'${text}'}), (e:Entry {id:'other-${i}/turn',entryId:'turn',sessionId:'other-${i}',role:'user',text:'${text}'}), (s)-[:HAS_TAKEAWAY]->(t), (t)-[:CITES]->(e)`,
    );
    result.close();
  }
} finally {
  await conn.close();
  await db.close();
}
