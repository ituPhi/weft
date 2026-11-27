import { createRequire } from "node:module";
import { resolve } from "node:path";
import { requireRepoMemory } from "../lib/repo-memory.mjs";

// Load the native binding through Node rather than Pi's TypeScript loader.
const require = createRequire(import.meta.url);
export async function memoryForCwd(cwd) {
  const { WEFT_DB_PATH, WEFT_PROJECT } = process.env;
  if (WEFT_DB_PATH)
    return {
      dbPath: resolve(WEFT_DB_PATH),
      project: resolve(WEFT_PROJECT || cwd),
      repository: undefined,
    };
  return { ...(await requireRepoMemory(cwd)), repository: true };
}

export async function searchWeft(query, cwd) {
  if (process.env.WEFT_SEMANTIC_SEARCH !== "1")
    throw new Error(
      "Semantic search is disabled. Enable WEFT_SEMANTIC_SEARCH=1 to send search questions to OpenAI.",
    );
  if (!query.trim()) throw new Error("Provide a non-empty search question.");
  const { dbPath, project } = await memoryForCwd(cwd);
  const url = new URL("../dist/takeaway-search.js", import.meta.url);
  const { createTakeawaySearch } = await import(url.href);
  return createTakeawaySearch(dbPath).searchTakeaways({ project, query });
}

export async function queryWeft(cypher, cwd) {
  const statement = cypher.trim().replace(/;$/, "");
  if (!/^MATCH\s/i.test(statement) || statement.includes(";"))
    throw new Error("Use one MATCH query per call.");
  const { dbPath } = await memoryForCwd(cwd);
  return readRows(dbPath, statement);
}

export async function evidenceWeft(ids, cwd) {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 5 ||
    ids.some((id) => typeof id !== "string" || !id.trim())
  )
    throw new Error("Pass one to five non-empty takeaway IDs.");
  const { dbPath, project } = await memoryForCwd(cwd);
  return readRows(
    dbPath,
    `
    MATCH (s:Session {project:$project})-[:HAS_TAKEAWAY]->(t:Takeaway)-[:CITES]->(e:Entry)
    WHERE t.id IN $ids AND e.sessionId = s.id
    RETURN t.id AS takeawayId, s.id AS sessionId, e.entryId AS entryId,
           e.role AS role, left(e.text, 1200) AS excerpt, size(e.text) > 1200 AS excerptTruncated
    ORDER BY takeawayId, entryId LIMIT 51
  `,
    { project, ids },
  );
}

async function readRows(dbPath, statement, params) {
  const { Database, Connection } = require("@ladybugdb/core");
  const db = new Database(dbPath, 0, true, true); // read-only
  const connection = new Connection(db);
  try {
    connection.setQueryTimeout(3000);
    const result = params
      ? await connection.execute(await connection.prepare(statement), params)
      : await connection.query(statement);
    try {
      const rows = [];
      let bytes = 0;
      let truncated = false;
      while (result.hasNext()) {
        const row = await result.getNext();
        const encoded = JSON.stringify(row, (_key, value) =>
          typeof value === "bigint" ? value.toString() : value,
        );
        bytes += Buffer.byteLength(encoded);
        if (rows.length === 50 || bytes > 24_000) {
          truncated = true;
          break;
        }
        rows.push(JSON.parse(encoded));
      }
      return { rows, truncated };
    } finally {
      result.close();
    }
  } finally {
    try {
      await connection.close();
    } finally {
      await db.close();
    }
  }
}
