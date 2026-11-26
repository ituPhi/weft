import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

// Load the native binding through Node rather than Pi's TypeScript loader.
const require = createRequire(import.meta.url);
const defaultPath = fileURLToPath(
  new URL("../.local/weft.lbdb", import.meta.url),
);

function databasePath() {
  return resolve(process.env.WEFT_DB_PATH || defaultPath);
}

export async function searchWeft(query, cwd) {
  if (process.env.WEFT_SEMANTIC_SEARCH !== "1")
    throw new Error(
      "Semantic search is disabled. Enable WEFT_SEMANTIC_SEARCH=1 to send search questions to OpenAI.",
    );
  if (!query.trim()) throw new Error("Provide a non-empty search question.");
  const url = new URL("../dist/takeaway-search.js", import.meta.url);
  const { createTakeawaySearch } = await import(url.href);
  return createTakeawaySearch(databasePath()).searchTakeaways({
    project: resolve(process.env.WEFT_PROJECT || cwd),
    query,
  });
}

export async function queryWeft(cypher) {
  const statement = cypher.trim().replace(/;$/, "");
  if (!/^MATCH\s/i.test(statement) || statement.includes(";"))
    throw new Error("Use one MATCH query per call.");
  const { Database, Connection } = require("@ladybugdb/core");
  const db = new Database(databasePath(), 0, true, true); // read-only
  const connection = new Connection(db);
  try {
    connection.setQueryTimeout(3000);
    const result = await connection.query(statement);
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
