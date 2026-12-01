import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { Connection, Database } from "@ladybugdb/core";
import { ensureSchema } from "../dist/schema.js";
import {
  takeawayRelationTypes,
  validateRelationProbabilities,
} from "../lib/takeaway-relations.mjs";
import { requireRepoMemory } from "../lib/repo-memory.mjs";

const [run, path, option, ...extra] = process.argv.slice(2);
if (
  !run ||
  path?.startsWith("--") ||
  (option &&
    ![
      "--upgrade-v4",
      "--upgrade-v5",
      "--upgrade-v6",
      "--upgrade-v7",
      "--upgrade-v8",
    ].includes(option)) ||
  extra.length
)
  throw new Error(
    "Usage: node scripts/import-session-graph.mjs <run-directory> [<db-file> [--upgrade-v4|--upgrade-v5|--upgrade-v6|--upgrade-v7|--upgrade-v8]]",
  );
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const revisions = (await readdir(run, { withFileTypes: true })).filter(
  (e) => e.isDirectory() && e.name.startsWith("after-links-"),
);
if (revisions.length > 1)
  throw new Error(
    "Ambiguous post-link revisions; select one before importing.",
  );
const base = dirname(run);
const manifest = await json(join(base, "manifest.json"));
if (typeof manifest.project !== "string" || !manifest.project.trim())
  throw new Error("Manifest must specify the original session project path.");
const explicitDbPath = path ?? process.env.WEFT_DB_PATH;
const memory = explicitDbPath
  ? { dbPath: explicitDbPath, project: manifest.project }
  : await requireRepoMemory(manifest.project);
const { edges } = await json(join(run, "relationships.json"));
const db = new Database(memory.dbPath);
const conn = new Connection(db);
const statements = new Map();
async function query(sql, params) {
  if (params && !statements.has(sql))
    statements.set(sql, await conn.prepare(sql));
  const result = params
    ? await conn.execute(statements.get(sql), params)
    : await conn.query(sql);
  try {
    return await result.getAll();
  } finally {
    result.close();
  }
}

async function linkPrevious(sessionId, branch) {
  for (let i = 1; i < branch.length; i++) {
    const rows = await query(
      "MATCH (later:Entry {id:$later}), (earlier:Entry {id:$earlier}) MERGE (later)-[:PREVIOUS]->(earlier) RETURN later.id",
      {
        later: JSON.stringify([sessionId, branch[i]]),
        earlier: JSON.stringify([sessionId, branch[i - 1]]),
      },
    );
    if (rows.length !== 1) throw new Error("Missing PREVIOUS edge endpoint");
  }
}

function takeawayScores(scores, tid) {
  const columns = {};
  for (const name of ["event", "fact", "howTo", "preference"]) {
    const score = scores?.[name];
    if (!Number.isFinite(score) || score < 0 || score > 1) {
      throw new Error(
        `Invalid ${tid} scores.${name}: expected a number in [0, 1]`,
      );
    }
    columns[`${name}Score`] = score;
  }
  return columns;
}

async function importSession(s) {
  const blocks = await json(join(base, s.transcript));
  const result = await json(join(run, s.sessionId, "result.json"));
  let passage = result.consolidation?.passage ?? "";
  if (revisions.length) {
    const revised = await json(
      join(run, revisions[0].name, `${s.sessionId}.json`),
    );
    if (
      JSON.stringify(revised.takeaways) !== JSON.stringify(result.takeaways) ||
      !revised.consolidation?.passage?.trim()
    )
      throw new Error(`Invalid post-link revision: ${s.sessionId}`);
    passage = revised.consolidation.passage;
  }
  const [header, ...raw] = (await readFile(s.path, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  if (header.id !== s.sessionId || header.cwd !== manifest.project)
    throw new Error("Session identity mismatch");
  const byId = new Map(raw.map((e) => [e.id, e]));
  // Freeze at the last reviewed entry, not the current tip of a possibly resumed file.
  const leaf = blocks.at(-1)?.id;
  const grouped = Map.groupBy(blocks, (b) => b.id);
  const ancestry = new Set();
  for (let id = leaf; id != null; ) {
    if (!byId.has(id) || ancestry.has(id))
      throw new Error("Broken source branch");
    ancestry.add(id);
    id = byId.get(id).parentId;
  }
  if (!leaf || [...grouped.keys()].some((id) => !ancestry.has(id)))
    throw new Error("Transcript does not match source branch");
  // Ancestry was collected leaf-first. Keep only reviewed entries, in branch order.
  const retainedBranch = [...ancestry]
    .reverse()
    .filter((id) => grouped.has(id));
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([blocks, result]))
    .digest("hex");
  const params = {
    sid: s.sessionId,
    project: memory.project,
    cwd: header.cwd,
    leaf,
    start: header.timestamp,
    endTime: byId.get(leaf).timestamp,
    passage,
    fingerprint,
  };
  const old = await query(
    "MATCH (s:Session {id:$id}) RETURN s.fingerprint AS fp, s.passage AS passage",
    { id: s.sessionId },
  );
  if (old[0]?.fp === fingerprint) {
    await linkPrevious(s.sessionId, retainedBranch);
    if (revisions.length && old[0].passage !== passage)
      await query("MATCH (s:Session {id:$sid}) SET s.passage=$passage", {
        sid: s.sessionId,
        passage,
      });
    return;
  }
  if (old[0]?.fp) throw new Error(`Conflicting import: ${s.sessionId}`);
  await query(
    "MERGE (s:Session {id:$sid}) SET s.project=$project,s.cwd=$cwd,s.leafId=$leaf,s.startedAt=$start,s.endedAt=$endTime,s.passage=$passage,s.fingerprint=$fingerprint",
    params,
  );
  for (const [entryId, parts] of grouped) {
    await query(
      `MATCH (s:Session {id:$sid}) MERGE (e:Entry {id:$id}) SET e.sessionId=$sid,e.entryId=$entryId,e.role=$role,e.project=$project,e.timestamp=$time,e.text=$text,e.blocks=$blocks MERGE (s)-[:HAS_ENTRY]->(e)`,
      {
        sid: s.sessionId,
        id: JSON.stringify([s.sessionId, entryId]),
        entryId,
        role: parts[0].role,
        project: memory.project,
        time: byId.get(entryId).timestamp,
        text: parts.flatMap((p) => (p.text ? [p.text] : [])).join("\n"),
        blocks: JSON.stringify(parts),
      },
    );
  }
  await linkPrevious(s.sessionId, retainedBranch);
  for (const [i, t] of result.takeaways.entries()) {
    const tid = `${s.sessionId}/takeaway-${i + 1}`;
    for (const field of ["entities", "openQuestions"]) {
      if (
        !Array.isArray(t[field]) ||
        t[field].some((s) => typeof s !== "string" || !s.trim())
      )
        throw new Error(
          `Invalid ${tid}.${field}; v4 requires fresh extraction.`,
        );
    }
    await query(
      `MATCH (s:Session {id:$sid}) CREATE (t:Takeaway {
        id:$tid,text:$text,scope:$scope,entities:$entities,openQuestions:$openQuestions,eventScore:$eventScore,factScore:$factScore,
        howToScore:$howToScore,preferenceScore:$preferenceScore
      }) CREATE (s)-[:HAS_TAKEAWAY]->(t)`,
      {
        sid: s.sessionId,
        tid,
        text: t.text,
        scope: t.scope,
        entities: t.entities,
        openQuestions: t.openQuestions,
        ...takeawayScores(t.scores, tid),
      },
    );
    if (!t.evidence.length) throw new Error(`Uncited takeaway ${tid}`);
    for (const entryId of new Set(t.evidence)) {
      if (!grouped.has(entryId)) throw new Error(`Missing citation ${entryId}`);
      await query(
        "MATCH (t:Takeaway {id:$tid}),(e:Entry {id:$eid}) MERGE (t)-[:CITES]->(e)",
        { tid, eid: JSON.stringify([s.sessionId, entryId]) },
      );
    }
  }
}
try {
  await ensureSchema(conn, {
    upgradeV4: option === "--upgrade-v4",
    upgradeV5: option === "--upgrade-v5",
    upgradeV6: option === "--upgrade-v6",
    upgradeV7: option === "--upgrade-v7",
    upgradeV8: option === "--upgrade-v8",
  });
  await query("BEGIN TRANSACTION");
  try {
    for (const s of manifest.sessions) await importSession(s);
    for (const { from, relation, to, probabilities } of edges) {
      if (!Object.hasOwn(takeawayRelationTypes, relation))
        throw new Error(`Unknown relation ${relation}`);
      const type = takeawayRelationTypes[relation];
      // Older run files contain only the label. Never invent scores or erase
      // an existing distribution when replaying one of those files.
      const scores =
        probabilities === undefined
          ? undefined
          : JSON.stringify(validateRelationProbabilities(probabilities));
      const rows = await query(
        `MATCH (s:Session {project:$project})-[:HAS_TAKEAWAY]->(a:Takeaway {id:$src}), (q:Session {project:$project})-[:HAS_TAKEAWAY]->(b:Takeaway {id:$dst}) WHERE s.id <> q.id MERGE (a)-[r:${type}]->(b) ${scores === undefined ? "" : "SET r.probabilities=$scores"} RETURN a.id`,
        {
          src: from,
          dst: to,
          project: memory.project,
          ...(scores === undefined ? {} : { scores }),
        },
      );
      if (rows.length !== 1) throw new Error("Missing edge endpoint");
    }
    await query("COMMIT");
  } catch (err) {
    await query("ROLLBACK").catch(() => {});
    throw err;
  }
} finally {
  await conn.close();
  await db.close();
}
