import { realpath, stat } from "node:fs/promises";
import { Connection, Database } from "@ladybugdb/core";
import { validateTakeawayEmbedding } from "../dist/takeaway-search.js";
import { resolveImportMemory } from "./repo-memory.mjs";

const nonempty = (value) => typeof value === "string" && !!value.trim();

export function evidenceWindow(evidence) {
  if (!Array.isArray(evidence) || !evidence.length) return undefined;
  const ids = new Set();
  const times = [];
  for (const entry of evidence) {
    if (
      !nonempty(entry?.entryId) ||
      ids.has(entry.entryId) ||
      typeof entry.text !== "string" ||
      !["user", "assistant", "toolResult"].includes(entry.role) ||
      typeof entry.timestamp !== "string" ||
      !Number.isFinite(Date.parse(entry.timestamp))
    )
      return undefined;
    ids.add(entry.entryId);
    times.push(Date.parse(entry.timestamp));
  }
  return { start: Math.min(...times), end: Math.max(...times) };
}

export function newClaims(
  sessionId,
  { entries, blocks },
  takeaways,
  embeddings,
) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const parts = Map.groupBy(blocks, ({ id }) => id);
  return takeaways.map(({ evidence, text }, i) => ({
    id: `${sessionId}/takeaway-${i + 1}`,
    sessionId,
    text,
    ...embeddings[i],
    evidence: [...new Set(evidence)].map((entryId) => {
      const entry = byId.get(entryId);
      if (!entry) throw new Error(`Missing reviewed citation: ${entryId}`);
      return {
        entryId,
        text: parts
          .get(entryId)
          .flatMap((p) => (p.text ? [p.text] : []))
          .join("\n"),
        role: entry.role,
        timestamp: entry.timestamp,
      };
    }),
  }));
}

// Read only the named database, and use the importer's project key for it.
export async function readPriorClaims(path, project, currentSessions) {
  const dbPath = await realpath(path);
  if (!(await stat(dbPath)).isFile())
    throw new Error("Expected a Weft database file.");
  const { project: dbProject } = await resolveImportMemory(project, dbPath);
  const db = new Database(dbPath, 0, true, true);
  const conn = new Connection(db);
  try {
    const statement =
      await conn.prepare(`MATCH (s:Session {project:$project})-[:HAS_TAKEAWAY]->(t:Takeaway)-[:CITES]->(e:Entry)
      WHERE s.fingerprint IS NOT NULL AND s.fingerprint <> ''
      RETURN s.id AS sessionId, t.id AS id, t.text AS text, t.embedding AS embedding,
             t.embeddingModel AS embeddingModel, t.embeddingTextHash AS embeddingTextHash,
             e.sessionId AS entrySession, e.project AS entryProject,
             e.entryId AS entryId, e.text AS entryText, e.role AS role, e.timestamp AS timestamp`);
    const result = await conn.execute(statement, { project: dbProject });
    try {
      const claims = new Map();
      const invalid = new Set();
      for (const row of await result.getAll()) {
        const {
          id,
          sessionId,
          entryId,
          entrySession,
          entryProject,
          entryText,
          role,
          timestamp,
          ...claim
        } = row;
        if (currentSessions.has(sessionId)) continue;
        if (entrySession !== sessionId || entryProject !== dbProject)
          invalid.add(id);
        if (!claims.has(id))
          claims.set(id, { id, sessionId, ...claim, evidence: [] });
        claims
          .get(id)
          .evidence.push({ entryId, text: entryText, role, timestamp });
      }
      return [...claims.values()].filter(({ id }) => !invalid.has(id));
    } finally {
      result.close();
    }
  } finally {
    await conn.close();
    await db.close();
  }
}

function prepared(claim) {
  const window = evidenceWindow(claim.evidence);
  if (!window || !nonempty(claim.text)) return undefined;
  try {
    const { embedding } = validateTakeawayEmbedding(claim.text, claim);
    const norm = Math.sqrt(embedding.reduce((sum, x) => sum + x * x, 0));
    return { ...claim, ...window, embedding, norm };
  } catch {
    return undefined;
  }
}

export function nominateCrossLinks(project, current, prior) {
  const candidates = [];
  const old = prior.flatMap((claim) => prepared(claim) ?? []);
  for (const claim of current) {
    const next = prepared(claim);
    if (!next)
      throw new Error(`Invalid reviewed evidence or embedding for ${claim.id}`);
    const ranked = [];
    for (const other of old) {
      if (
        other.embeddingModel !== next.embeddingModel ||
        other.embedding.length !== next.embedding.length
      )
        throw new Error(
          "Cross-import nomination requires the same embedding space.",
        );
      if (other.sessionId === next.sessionId) continue;
      const later = next.end < other.start ? other : next;
      const earlier = later === next ? other : next;
      if (earlier.end >= later.start) continue;
      const dot = next.embedding.reduce(
        (sum, x, i) => sum + x * other.embedding[i],
        0,
      );
      ranked.push({
        later,
        earlier,
        similarity: dot / (next.norm * other.norm),
        id: other.id,
      });
    }
    ranked.sort(
      (a, b) => b.similarity - a.similarity || a.id.localeCompare(b.id),
    );
    for (const { later, earlier } of ranked.slice(0, 3)) {
      candidates.push({
        fromId: later.id,
        toId: earlier.id,
        fromText: later.text,
        toText: earlier.text,
        fromEvidence: later.evidence,
        toEvidence: earlier.evidence,
      });
    }
  }
  return { project, candidates };
}
