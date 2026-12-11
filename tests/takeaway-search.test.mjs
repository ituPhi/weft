import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Connection, Database } from "@ladybugdb/core";
import { ensureSchema } from "../dist/schema.js";
import { createTakeawaySearch } from "../dist/takeaway-search.js";

const vectors = new Map([
  ["search phrase", [1, 0]],
  ["Best local match", [1, 0]],
  ["Second local match", [3, 4]],
  ["Best foreign match", [1, 0]],
  ["Revised local takeaway", [0, 1]],
]);

async function fixture(t, beforeEmbedding) {
  const directory = await mkdtemp(join(tmpdir(), "weft-search-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "scratch.lbdb");

  async function withDb(action) {
    const db = new Database(path);
    const connection = new Connection(db);
    async function query(cypher) {
      const result = await connection.query(cypher);
      try {
        return await result.getAll();
      } finally {
        result.close();
      }
    }
    try {
      return await action(connection, query);
    } finally {
      try {
        await connection.close();
      } finally {
        await db.close();
      }
    }
  }

  await withDb(async (connection, query) => {
    await ensureSchema(connection);
    await query(`
      CREATE (local:Session {id: 'local-session', project: 'local'}),
             (foreign:Session {id: 'foreign-session', project: 'foreign'}),
             (best:Takeaway {id: 'best', text: 'Best local match', scope: 'project'}),
             (second:Takeaway {id: 'second', text: 'Second local match', scope: 'project'}),
             (other:Takeaway {id: 'other', text: 'Best foreign match', scope: 'project'}),
             (source:Entry {id: 'source', sessionId: 'local-session',
                            entryId: 'original-turn', project: 'local', text: 'Original evidence'}),
             (local)-[:HAS_TAKEAWAY]->(second),
             (local)-[:HAS_TAKEAWAY]->(best),
             (foreign)-[:HAS_TAKEAWAY]->(other),
             (local)-[:HAS_ENTRY]->(source),
             (best)-[:CITES]->(source)
    `);
  });

  const embeddedTexts = [];
  const { indexTakeaways, searchTakeaways } = createTakeawaySearch(
    path,
    async (texts) => {
      embeddedTexts.push([...texts]);
      await beforeEmbedding?.((cypher) => withDb((_, query) => query(cypher)));
      return texts.map((text) => {
        const coordinates = vectors.get(text);
        assert.ok(coordinates, `Unexpected embedding input: ${text}`);
        const vector = Array(1536).fill(0);
        vector.splice(0, coordinates.length, ...coordinates);
        return vector;
      });
    },
  );
  return {
    indexTakeaways,
    searchTakeaways,
    embeddedTexts,
    query: (cypher) => withDb((_, query) => query(cypher)),
  };
}

const localSearch = { project: "local", query: "search phrase" };

test("search ranks by cosine within the project and returns IDs for following citations", async (t) => {
  const { indexTakeaways, searchTakeaways, query } = await fixture(t);
  assert.deepEqual(await indexTakeaways(["other", "second", "best"]), {
    indexed: 3,
    skipped: 0,
  });
  const { hits, indexed, total } = await searchTakeaways(localSearch);
  assert.deepEqual({ indexed, total }, { indexed: 2, total: 2 });
  assert.deepEqual(
    hits.map(({ takeawayId, sessionId, text }) => [
      takeawayId,
      sessionId,
      text,
    ]),
    [
      ["best", "local-session", "Best local match"],
      ["second", "local-session", "Second local match"],
    ],
  );
  assert.ok(Math.abs(hits[0].similarity - 1) < 1e-6);
  assert.ok(Math.abs(hits[1].similarity - 0.6) < 1e-6);

  const [{ takeawayId, sessionId }] = hits;
  assert.deepEqual(
    await query(`
      MATCH (s:Session)-[:HAS_TAKEAWAY]->(t:Takeaway)-[:CITES]->(e:Entry)
      WHERE s.id = '${sessionId}' AND t.id = '${takeawayId}'
      RETURN e.entryId AS entryId, e.text AS text
    `),
    [{ entryId: "original-turn", text: "Original evidence" }],
  );
});

test("search reports project coverage and does not embed a query with no indexed candidates", async (t) => {
  const { indexTakeaways, searchTakeaways, embeddedTexts } = await fixture(t);
  await indexTakeaways(["other"]);
  embeddedTexts.length = 0;

  assert.deepEqual(await searchTakeaways(localSearch), {
    hits: [],
    indexed: 0,
    total: 2,
  });
  assert.deepEqual(embeddedTexts, []);

  await indexTakeaways(["second"]);
  embeddedTexts.length = 0;
  const { hits, indexed, total } = await searchTakeaways(localSearch);
  assert.deepEqual({ indexed, total }, { indexed: 1, total: 2 });
  assert.deepEqual(
    hits.map((hit) => hit.takeawayId),
    ["second"],
  );
  assert.deepEqual(embeddedTexts, [[localSearch.query]]);
});

test("index skips unchanged text but replaces a stale vector after an edit", async (t) => {
  const { indexTakeaways, searchTakeaways, embeddedTexts, query } =
    await fixture(t);
  assert.deepEqual(await indexTakeaways(["best", "second"]), {
    indexed: 2,
    skipped: 0,
  });
  embeddedTexts.length = 0;
  assert.deepEqual(await indexTakeaways(["best", "second"]), {
    indexed: 0,
    skipped: 2,
  });
  assert.deepEqual(embeddedTexts, []);

  await query(`
    MATCH (t:Takeaway {id: 'best'}) SET t.text = 'Revised local takeaway'
  `);
  const stale = await searchTakeaways(localSearch);
  assert.deepEqual(
    { indexed: stale.indexed, total: stale.total },
    {
      indexed: 1,
      total: 2,
    },
  );
  assert.deepEqual(
    stale.hits.map((hit) => hit.takeawayId),
    ["second"],
  );

  embeddedTexts.length = 0;
  assert.deepEqual(await indexTakeaways(["best", "second"]), {
    indexed: 1,
    skipped: 1,
  });
  assert.deepEqual(embeddedTexts, [["Revised local takeaway"]]);
  const fresh = await searchTakeaways(localSearch);
  assert.deepEqual(
    fresh.hits.map((hit) => hit.takeawayId),
    ["second", "best"],
  );
  assert.equal(fresh.hits[1].text, "Revised local takeaway");
  assert.ok(Math.abs(fresh.hits[1].similarity) < 1e-6);
});

test("v9 hosted vectors remain searchable but index instructs the user to upgrade", async (t) => {
  const { indexTakeaways, searchTakeaways, embeddedTexts, query } =
    await fixture(t);
  await indexTakeaways(["best"]);
  await query("ALTER TABLE Takeaway RENAME embedding TO vector");
  await query("ALTER TABLE Takeaway ADD embedding FLOAT[1536]");
  await query(
    "MATCH (t:Takeaway {id: 'best'}) SET t.embedding = CAST(t.vector AS FLOAT[1536])",
  );
  await query("ALTER TABLE Takeaway DROP vector");
  await query("ALTER TABLE Takeaway DROP embeddingDimensions");
  await query("MATCH (s:WeftSchema {id: 'weft'}) SET s.version = 9");
  const result = await searchTakeaways(localSearch);
  assert.equal(result.indexed, 1);
  assert.equal(result.hits[0]?.takeawayId, "best");
  embeddedTexts.length = 0;
  await assert.rejects(
    indexTakeaways(["second"]),
    /v9.*weft init --upgrade-v9/,
  );
  assert.deepEqual(embeddedTexts, []);
});

test("index rechecks all selected projects in the write transaction after embedding", async (t) => {
  const racedModel = `ollama:sha256:${"a".repeat(64)}:2`;
  const { indexTakeaways, query, embeddedTexts } = await fixture(t, (query) =>
    query(`
    MATCH (t:Takeaway {id: 'second'}) SET t.embedding = CAST([1, 0] AS FLOAT[]),
      t.embeddingModel = '${racedModel}', t.embeddingDimensions = 2
  `),
  );
  await assert.rejects(
    indexTakeaways(["best", "other"]),
    /Incompatible embedding space/,
  );
  assert.equal(embeddedTexts.length, 1);
  assert.deepEqual(
    await query(`
    MATCH (t:Takeaway) RETURN t.id AS id, t.embeddingModel AS model ORDER BY id
  `),
    [
      { id: "best", model: null },
      { id: "other", model: null },
      { id: "second", model: racedModel },
    ],
  );
});
