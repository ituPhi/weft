import { Connection, Database } from "@ladybugdb/core";
import { ensureSchema } from "../../dist/schema.js";

export const key = "/original/project/.git";

export async function database(path, readOnly, fn) {
  const db = new Database(path, 0, true, readOnly);
  const connection = new Connection(db);
  try {
    await fn(connection, async (query) => {
      const result = await connection.query(query);
      try {
        return await result.getAll();
      } finally {
        result.close();
      }
    });
  } finally {
    await connection.close();
    await db.close();
  }
}

export async function seed(path, extra) {
  await database(path, false, async (connection, query) => {
    await ensureSchema(connection);
    await query(
      `CREATE (s:Session {id:'s', project:'${key}'})-[:HAS_TAKEAWAY]->(:Takeaway {id:'t'})-[:CITES]->(:Entry {id:'e', sessionId:'s', project:'${key}'}), (:Finding {id:'f', project:'${key}'})`,
    );
    if (extra) await query(extra);
    await query("CHECKPOINT");
  });
}
