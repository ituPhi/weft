// Both harnesses expose the same read-only query contract. Only presentation,
// tool registration and the session directory come from the harness.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute, resolve } from "node:path";
import { readModelConfig, resolveModelPlan } from "./model-config.mjs";
import { requireRepoMemory } from "./repo-memory.mjs";

// Resolve the native binding from Weft, not from the calling harness.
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

function semanticSearchPlan() {
  const setting = process.env.WEFT_SEMANTIC_SEARCH;
  if (setting !== undefined && setting !== "1")
    throw new Error(
      "Semantic search is disabled by WEFT_SEMANTIC_SEARCH. Use cypher or evidenceFor for local reads.",
    );
  const plan = resolveModelPlan(readModelConfig(), "search");
  if (plan.provider === "openai" && !process.env.OPENAI_API_KEY?.trim())
    throw new Error(
      "Semantic search is unavailable without OPENAI_API_KEY. Use cypher or evidenceFor for local reads.",
    );
  return plan;
}

export function semanticSearchStatus() {
  try {
    return semanticSearchPlan().provider === "ollama"
      ? "Semantic search is enabled in this session. The query mode sends the question to local Ollama."
      : "Semantic search is enabled in this session. The query mode sends the question to OpenAI.";
  } catch (error) {
    return error.message;
  }
}

export async function searchWeft(query, cwd) {
  const plan = semanticSearchPlan();
  if (!query.trim()) throw new Error("Provide a non-empty search question.");
  const { dbPath, project } = await memoryForCwd(cwd);
  const url = new URL("../dist/takeaway-search.js", import.meta.url);
  const { createTakeawaySearch } = await import(url.href);
  return createTakeawaySearch(dbPath, plan).searchTakeaways({ project, query });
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

export const memorySkill = new URL(
  "../extensions/skills/weft-memory/SKILL.md",
  import.meta.url,
);

export async function runMemoryQuery(args, cwd, { repoOnly = false } = {}) {
  if (
    !args ||
    typeof args !== "object" ||
    Array.isArray(args) ||
    Object.keys(args).some(
      (key) => !["cypher", "query", "evidenceFor"].includes(key),
    )
  )
    throw new Error(
      "Expected cypher, query, evidenceFor, or an empty object for help.",
    );
  const { cypher, query, evidenceFor } = args;
  const modes = [cypher, query, evidenceFor].filter(
    (value) => value !== undefined,
  );
  if (modes.length > 1)
    throw new Error("Choose one mode: query, evidenceFor, or cypher.");
  if (!modes.length)
    return `${semanticSearchStatus()}\n\n${await readFile(memorySkill, "utf8")}`;
  if (typeof cwd !== "string" || !isAbsolute(cwd))
    throw new Error("Expected an absolute session directory.");
  if (repoOnly && (process.env.WEFT_DB_PATH || process.env.WEFT_PROJECT))
    throw new Error(
      "Unset WEFT_DB_PATH and WEFT_PROJECT to read this checkout’s memory.",
    );
  if (evidenceFor !== undefined) return evidenceWeft(evidenceFor, cwd);
  if (query !== undefined) {
    if (typeof query !== "string")
      throw new Error("Expected a search question string.");
    return searchWeft(query, cwd);
  }
  if (typeof cypher !== "string") throw new Error("Expected a Cypher string.");
  return queryWeft(cypher, cwd);
}
