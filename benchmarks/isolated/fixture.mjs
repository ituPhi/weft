import { Connection, Database } from "@ladybugdb/core";
import { schemaVersion } from "../../dist/schema.js";

const nodes = ["Session", "Entry", "Finding"];

async function withDatabase(path, readOnly, run) {
  const db = new Database(path, 0, true, readOnly);
  try {
    const connection = new Connection(db);
    try {
      return await run(async (cypher, params) => {
        const result = params
          ? await connection.execute(await connection.prepare(cypher), params)
          : await connection.query(cypher);
        try {
          return await result.getAll();
        } finally {
          result.close();
        }
      });
    } finally {
      await connection.close();
    }
  } finally {
    await db.close();
  }
}

async function scopedCitations(query, project) {
  const [{ count }] = await query(
    `MATCH (s:Session {project: $project})-[:HAS_TAKEAWAY]->(:Takeaway)-[:CITES]->(e:Entry {project: $project})
     WHERE e.sessionId = s.id RETURN count(*) AS count`,
    { project },
  );
  return count;
}

async function remap(path, project, mounted) {
  const expected = await withDatabase(path, false, async (query) => {
    const meta = await query(
      "MATCH (n:WeftSchema) RETURN n.id AS id, n.version AS version LIMIT 2",
    ).catch((error) => {
      throw new Error(`Cannot read Weft schema metadata: ${error.message}`);
    });
    if (
      meta.length !== 1 ||
      meta[0].id !== "weft" ||
      Number(meta[0].version) !== schemaVersion
    ) {
      throw new Error(
        `Expected Weft schema v${schemaVersion}; no migration was run`,
      );
    }
    for (const label of nodes) {
      const [{ count }] = await query(
        `MATCH (n:${label}) WHERE n.project IS NULL OR n.project <> $project RETURN count(*) AS count`,
        { project },
      );
      if (count > 0)
        throw new Error(`Unexpected or missing ${label} project key`);
    }

    const ambiguous = await query(
      `MATCH (:Session)-[:HAS_TAKEAWAY]->(t:Takeaway)
       WITH t, count(*) AS owners WHERE owners > 1 RETURN t.id LIMIT 1`,
    );
    if (ambiguous.length) throw new Error("Ambiguous takeaway ownership");

    const [{ count }] = await query(
      "MATCH (:Takeaway)-[:CITES]->(:Entry) RETURN count(*) AS count",
    );
    if (count <= 0 || count !== (await scopedCitations(query, project))) {
      throw new Error("Missing or out-of-scope citation evidence");
    }
    await query("BEGIN TRANSACTION");
    try {
      for (const label of nodes) {
        await query(`MATCH (n:${label}) SET n.project = $mounted`, { mounted });
      }
      await query("COMMIT");
    } catch (error) {
      await query("ROLLBACK").catch(() => {});
      throw error;
    }
    await query("CHECKPOINT");
    return count;
  });
  const actual = await withDatabase(path, true, (query) =>
    scopedCitations(query, mounted),
  );
  if (actual !== expected)
    throw new Error("Mounted project citation count changed");
}

try {
  const [path, project, mounted] = process.argv.slice(2);
  if (!path || !project || !mounted)
    throw new Error("Expected DB and both project keys");
  await remap(path, project, mounted);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
