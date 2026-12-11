import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Connection, Database } from "@ladybugdb/core";
import { ensureSchema } from "../dist/schema.js";
import { validateTakeawayEmbedding } from "../dist/takeaway-search.js";
import {
  takeawayRelationTypes,
  validateRelationProbabilities,
} from "../lib/takeaway-relations.mjs";
import { resolveImportMemory } from "../lib/repo-memory.mjs";
import { loadReviewedBatch } from "../lib/session-source.mjs";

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
      "--upgrade-v9",
    ].includes(option)) ||
  extra.length
)
  throw new Error(
    "Usage: node scripts/import-session-graph.mjs <run-directory> [<db-file> [--upgrade-v4|--upgrade-v5|--upgrade-v6|--upgrade-v7|--upgrade-v8|--upgrade-v9]]",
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
const memory = await resolveImportMemory(
  manifest.project,
  path ?? process.env.WEFT_DB_PATH,
);
const { edges } = await json(join(run, "relationships.json"));
const runFiles = await readdir(run);
if (
  runFiles.includes("cross-link-candidates.json") &&
  !runFiles.includes("cross-links.json")
)
  throw new Error("Cross-link candidates are pending review and judging.");
const reviewedSessions = await loadReviewedBatch(run, manifest, {
  legacyImport: true,
});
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

const takeawayKinds = ["event", "fact", "howTo", "preference"];

function takeawayClassification(takeaway, tid) {
  const { labels, scores } = takeaway;
  const labeled = Object.hasOwn(takeaway, "labels");
  if (labeled && Object.hasOwn(takeaway, "scores"))
    throw new Error(`Invalid ${tid}: expected labels or scores, not both`);
  if (
    labeled &&
    (!Array.isArray(labels) ||
      labels.some((label) => !takeawayKinds.includes(label)) ||
      new Set(labels).size !== labels.length)
  )
    throw new Error(`Invalid ${tid}.labels: expected unique takeaway labels`);
  const columns = { labels: labeled ? labels : null };
  for (const name of takeawayKinds) {
    const score = labeled ? null : scores?.[name];
    if (!labeled && (!Number.isFinite(score) || score < 0 || score > 1)) {
      throw new Error(
        `Invalid ${tid} scores.${name}: expected a number in [0, 1]`,
      );
    }
    columns[`${name}Score`] = score;
  }
  return columns;
}

async function loadEmbeddings(sessionId, takeaways) {
  const file = join(run, sessionId, "embeddings.json");
  try {
    const { embeddings } = await json(file);
    if (!Array.isArray(embeddings) || embeddings.length !== takeaways.length)
      throw new Error(`Expected ${takeaways.length} embedding records.`);
    return takeaways.map(({ text }, i) => {
      try {
        const input = embeddings[i];
        if (
          input &&
          Object.hasOwn(input, "embeddingDimensions") &&
          input.embeddingDimensions !== input.embedding?.length
        )
          throw new Error(
            "Expected embeddingDimensions to equal vector length",
          );
        const record = validateTakeawayEmbedding(text, input);
        return { ...record, embeddingDimensions: record.embedding.length };
      } catch (err) {
        throw new Error(`Takeaway ${i + 1}: ${err.message}`, { cause: err });
      }
    });
  } catch (err) {
    if (err.code === "ENOENT" && !takeaways.length) return [];
    throw new Error(
      `Cannot import ${file}: ${err.message}\nReview the takeaway texts, then run: node --env-file-if-exists=.env scripts/embed-run-takeaways.mjs <run-directory> --approve`,
      { cause: err },
    );
  }
}

let projectEmbeddingSpace;
function checkEmbeddingSpace(model, dimensions) {
  const space = { model, dimensions };
  if (projectEmbeddingSpace && !isDeepStrictEqual(projectEmbeddingSpace, space))
    throw new Error(
      `Incompatible embedding space for ${memory.project}: expected ${JSON.stringify(projectEmbeddingSpace)}, received ${JSON.stringify(space)}`,
    );
  projectEmbeddingSpace = space;
}

async function importSession(s, { blocks, entries, cwd, startedAt, digest }) {
  const result = await json(join(run, s.sessionId, "result.json"));
  const embeddings = await loadEmbeddings(s.sessionId, result.takeaways);
  for (const record of embeddings)
    checkEmbeddingSpace(record.embeddingModel, record.embeddingDimensions);
  const classifications = result.takeaways.map((t, i) =>
    takeawayClassification(t, `${s.sessionId}/takeaway-${i + 1}`),
  );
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
  const leaf = entries.at(-1);
  if (!leaf) throw new Error(`No reviewed entries: ${s.sessionId}`);
  const grouped = Map.groupBy(blocks, (b) => b.id);
  const retainedBranch = entries.map(({ id }) => id);
  // Keep Pi's persisted fingerprint independent of how its format is declared.
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify(
        s.format === undefined || s.format === "pi-jsonl-v1"
          ? [blocks, result]
          : [blocks, result, digest],
      ),
    )
    .digest("hex");
  const params = {
    sid: s.sessionId,
    project: memory.project,
    cwd,
    leaf: leaf.id,
    start: startedAt,
    endTime: leaf.timestamp,
    passage,
    fingerprint,
  };
  const old = await query(
    "MATCH (s:Session {id:$id}) RETURN s.fingerprint AS fp, s.passage AS passage, s.project AS project",
    { id: s.sessionId },
  );
  if (old[0] && old[0].project !== memory.project)
    throw new Error(`Conflicting import project: ${s.sessionId}`);
  if (old[0]?.fp === fingerprint) {
    for (const [i, embedding] of embeddings.entries()) {
      const tid = `${s.sessionId}/takeaway-${i + 1}`;
      const rows = await query(
        `MATCH (s:Session {id:$sid})-[:HAS_TAKEAWAY]->(t:Takeaway {id:$tid})
         WHERE t.text=$text
         SET t.embedding=CAST($embedding AS FLOAT[]), t.embeddingDimensions=$embeddingDimensions,
             t.embeddingModel=$embeddingModel,t.embeddingTextHash=$embeddingTextHash
         RETURN t.id`,
        { sid: s.sessionId, tid, text: result.takeaways[i].text, ...embedding },
      );
      if (rows.length !== 1)
        throw new Error(`Missing or changed imported takeaway ${tid}`);
    }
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
  for (const { id: entryId, role, timestamp } of entries) {
    const parts = grouped.get(entryId);
    await query(
      `MATCH (s:Session {id:$sid}) MERGE (e:Entry {id:$id}) SET e.sessionId=$sid,e.entryId=$entryId,e.role=$role,e.project=$project,e.timestamp=$time,e.text=$text,e.blocks=$blocks MERGE (s)-[:HAS_ENTRY]->(e)`,
      {
        sid: s.sessionId,
        id: JSON.stringify([s.sessionId, entryId]),
        entryId,
        role,
        project: memory.project,
        time: timestamp,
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
        howToScore:$howToScore,preferenceScore:$preferenceScore,labels:CAST($labels AS STRING[]),
        embedding:CAST($embedding AS FLOAT[]),embeddingDimensions:$embeddingDimensions,
        embeddingModel:$embeddingModel,embeddingTextHash:$embeddingTextHash
      }) CREATE (s)-[:HAS_TAKEAWAY]->(t)`,
      {
        sid: s.sessionId,
        tid,
        text: t.text,
        scope: t.scope,
        entities: t.entities,
        openQuestions: t.openQuestions,
        ...classifications[i],
        ...embeddings[i],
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
async function crossLinkEndpoint(id, text, evidence) {
  if (typeof id !== "string" || !id || typeof text !== "string")
    throw new Error("Expected takeaway IDs and text snapshots");
  const rows = await query(
    `MATCH (s:Session)-[:HAS_TAKEAWAY]->(t:Takeaway {id:$id})
     RETURN s.id AS sessionId, s.project AS project, s.fingerprint AS fingerprint, t.text AS text`,
    { id },
  );
  if (
    rows.length !== 1 ||
    rows[0].project !== memory.project ||
    !rows[0].fingerprint
  )
    throw new Error(`Missing imported endpoint in this project: ${id}`);
  const endpoint = rows[0];
  if (endpoint.text !== text) throw new Error(`Changed takeaway text: ${id}`);
  const cited = await query(
    `MATCH (t:Takeaway {id:$id})-[:CITES]->(e:Entry)
     RETURN e.sessionId AS sessionId, e.project AS project, e.entryId AS entryId,
            e.text AS text, e.role AS role, e.timestamp AS timestamp`,
    { id },
  );
  if (
    !Array.isArray(evidence) ||
    !cited.length ||
    cited.length !== evidence.length
  )
    throw new Error(`Changed evidence snapshot: ${id}`);
  const byId = new Map(evidence.map((entry) => [entry?.entryId, entry]));
  const times = cited.map((entry) => {
    const snapshot = byId.get(entry.entryId);
    if (
      !snapshot ||
      entry.project !== memory.project ||
      entry.sessionId !== endpoint.sessionId ||
      snapshot.text !== entry.text ||
      snapshot.role !== entry.role ||
      snapshot.timestamp !== entry.timestamp
    )
      throw new Error(`Changed evidence snapshot: ${id}`);
    byId.delete(entry.entryId);
    return Date.parse(entry.timestamp);
  });
  if (!times.every(Number.isFinite))
    throw new Error(`Invalid citation time: ${id}`);
  return {
    sessionId: endpoint.sessionId,
    start: Math.min(...times),
    end: Math.max(...times),
  };
}

async function importCrossLinks() {
  const file = join(run, "cross-links.json");
  try {
    const { project, checks } = await json(file);
    if (project !== manifest.project || !Array.isArray(checks))
      throw new Error("Expected the import project and a checks array");
    const inRun = new Set(manifest.sessions.map(({ sessionId }) => sessionId));
    const seen = new Set();
    for (const {
      fromId,
      toId,
      fromText,
      toText,
      fromEvidence,
      toEvidence,
      relation,
      probabilities,
    } of checks) {
      if (
        typeof relation !== "string" ||
        (relation !== "no_supported_link" &&
          !Object.hasOwn(takeawayRelationTypes, relation))
      )
        throw new Error(`Unknown relation ${relation}`);
      const scores = validateRelationProbabilities(probabilities);
      const source = await crossLinkEndpoint(fromId, fromText, fromEvidence);
      const target = await crossLinkEndpoint(toId, toText, toEvidence);
      if (
        source.sessionId === target.sessionId ||
        inRun.has(source.sessionId) === inRun.has(target.sessionId)
      )
        throw new Error(
          "Expected one run endpoint and one previously imported endpoint in distinct sessions",
        );
      if (target.end >= source.start)
        throw new Error("Expected strictly later-to-earlier citation times");
      const pair = JSON.stringify([fromId, toId]);
      if (seen.has(pair))
        throw new Error(`Duplicate cross-link check: ${pair}`);
      seen.add(pair);

      const params = { src: fromId, dst: toId };
      const existing = await query(
        `MATCH (a:Takeaway {id:$src})-[r]->(b:Takeaway {id:$dst})
         RETURN a.id AS source, label(r) AS type, r.probabilities AS probabilities
         UNION ALL
         MATCH (a:Takeaway {id:$dst})-[r]->(b:Takeaway {id:$src})
         RETURN a.id AS source, label(r) AS type, r.probabilities AS probabilities`,
        params,
      );
      const type = takeawayRelationTypes[relation];
      if (existing.length) {
        const [edge] = existing;
        if (
          existing.length !== 1 ||
          edge.source !== fromId ||
          edge.type !== type ||
          !edge.probabilities ||
          !isDeepStrictEqual(JSON.parse(edge.probabilities), scores)
        )
          throw new Error(`Conflicting imported cross-link: ${pair}`);
      } else if (type) {
        await query(
          `MATCH (a:Takeaway {id:$src}), (b:Takeaway {id:$dst})
           CREATE (a)-[:${type} {probabilities:$scores}]->(b)`,
          { ...params, scores: JSON.stringify(scores) },
        );
      }
    }
  } catch (err) {
    if (err.code !== "ENOENT")
      throw new Error(`Cannot import ${file}: ${err.message}`, { cause: err });
  }
}

try {
  await ensureSchema(conn, {
    upgradeV4: option === "--upgrade-v4",
    upgradeV5: option === "--upgrade-v5",
    upgradeV6: option === "--upgrade-v6",
    upgradeV7: option === "--upgrade-v7",
    upgradeV8: option === "--upgrade-v8",
    upgradeV9: option === "--upgrade-v9",
  });
  await query("BEGIN TRANSACTION");
  try {
    const spaces = await query(
      `MATCH (s:Session {project:$project})-[:HAS_TAKEAWAY]->(t:Takeaway)
       WHERE t.embedding IS NOT NULL AND t.embeddingModel IS NOT NULL
       RETURN DISTINCT t.embeddingModel AS model, size(t.embedding) AS dimensions`,
      { project: memory.project },
    );
    for (const { model, dimensions } of spaces)
      checkEmbeddingSpace(model, dimensions);
    for (const session of manifest.sessions) {
      await importSession(session, reviewedSessions.get(session.sessionId));
    }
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
    await importCrossLinks();
    await query("COMMIT");
  } catch (err) {
    await query("ROLLBACK").catch(() => {});
    throw err;
  }
} finally {
  await conn.close();
  await db.close();
}
