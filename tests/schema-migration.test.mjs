import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Connection, Database } from "@ladybugdb/core";
import { ensureSchema } from "../dist/schema.js";

const cli = fileURLToPath(new URL("../scripts/weft.mjs", import.meta.url));
const vector = [1, ...Array(1535).fill(0)];
const oldRelations = [
  "ANSWERS",
  "CORRECTS",
  "ADDS_DETAIL",
  "SUPERSEDES",
  "CONFLICTS_WITH",
];

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "weft-schema-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd });
  const path = join(cwd, ".git", "weft", "memory.lbdb");
  await mkdir(dirname(path), { recursive: true });
  return {
    init: (...args) =>
      execFileSync(process.execPath, [cli, "init", ...args], {
        cwd,
        encoding: "utf8",
        stdio: "pipe",
      }),
    async withDb(action) {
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
        return await action(query, connection);
      } finally {
        await connection.close();
        await db.close();
      }
    },
  };
}

async function seedOldSchema(query, version) {
  await query(
    "CREATE NODE TABLE WeftSchema (id STRING PRIMARY KEY, version INT64)",
  );
  await query(`CREATE (:WeftSchema {id: 'weft', version: ${version}})`);
  await query("CREATE NODE TABLE Entry (id STRING PRIMARY KEY, text STRING)");
  await query(
    `CREATE NODE TABLE Takeaway (id STRING PRIMARY KEY, text STRING, factScore DOUBLE${
      version >= 7
        ? ", embedding FLOAT[1536], embeddingModel STRING, embeddingTextHash STRING"
        : ""
    })`,
  );
  await query("CREATE REL TABLE CITES (FROM Takeaway TO Entry)");
  if (version >= 5)
    await query("CREATE REL TABLE PREVIOUS (FROM Entry TO Entry)");
  const relations =
    version >= 9
      ? [...oldRelations, "REPEATS"]
      : version >= 6
        ? oldRelations
        : oldRelations.slice(0, 3);
  for (const name of relations)
    await query(
      `CREATE REL TABLE ${name} (FROM Takeaway TO Takeaway${
        version >= 9 ? ", probabilities STRING" : ""
      })`,
    );
  if (version >= 8) {
    await query(`CREATE NODE TABLE Finding (
      id STRING PRIMARY KEY, project STRING, sessionId STRING, version STRING,
      kind STRING, judgment STRING, status STRING, snapshot STRING, draft STRING
    )`);
    await query("CREATE REL TABLE FINDING_EVIDENCE (FROM Finding TO Entry)");
    await query(`CREATE REL TABLE RELATED_TO (
      FROM Entry TO Entry, findingId STRING, version STRING, relation STRING, judgment STRING
    )`);
  }
  await query(`
    CREATE (t:Takeaway {id: 't', text: 'Takeaway text'}),
           (e:Entry {id: 'e', text: 'Source text'}),
           (:Entry {id: 'other'}), (t)-[:CITES]->(e)
  `);
}

async function assertVersion(query, version) {
  assert.deepEqual(
    await query("MATCH (s:WeftSchema) RETURN s.id AS id, s.version AS version"),
    [{ id: "weft", version }],
  );
}

async function assertFindingGraph(query) {
  await query(`
    MATCH (e:Entry {id: 'e'}), (other:Entry {id: 'other'})
    CREATE (f:Finding {id: 'f', project: 'p', sessionId: 's', version: '1', kind: 'link',
                       judgment: 'supported', status: 'accepted', snapshot: '{}', draft: '{}'}),
           (f)-[:FINDING_EVIDENCE]->(e),
           (e)-[:RELATED_TO {findingId: 'f', version: '1', relation: 'detail', judgment: 'supported'}]->(other)
  `);
  assert.deepEqual(
    await query(`
      MATCH (f:Finding)-[:FINDING_EVIDENCE]->(:Entry {id: 'e'})-[r:RELATED_TO]->(other:Entry)
      RETURN f.id AS id, r.findingId AS findingId, r.version AS version,
             r.relation AS relation, r.judgment AS judgment, other.id AS other
    `),
    [
      {
        id: "f",
        findingId: "f",
        version: "1",
        relation: "detail",
        judgment: "supported",
        other: "other",
      },
    ],
  );
}

async function assertTakeawayRelations(query) {
  const json = '{"none":0.25}';
  for (const name of [...oldRelations, "REPEATS"]) {
    assert.deepEqual(
      await query(`MATCH (a:Takeaway {id: 'a'}), (b:Takeaway {id: 'b'})
        CREATE (a)-[r:${name} {probabilities: '${json}'}]->(b)
        RETURN r.probabilities AS probabilities`),
      [{ probabilities: json }],
    );
  }
}

test("fresh init creates the v10 takeaway relations and finding graph", async (t) => {
  const { init, withDb } = await fixture(t);
  init();
  await withDb(async (query) => {
    await assertVersion(query, 10);
    await query("CREATE (:Entry {id: 'e'}), (:Entry {id: 'other'})");
    await query("CREATE (:Takeaway {id: 'a'}), (:Takeaway {id: 'b'})");
    await assertTakeawayRelations(query);
    await assertFindingGraph(query);
  });
});

test("v9 upgrade is explicit and preserves vectors, scores and relation probabilities", async (t) => {
  const { init, withDb } = await fixture(t);
  await withDb(async (query) => {
    await seedOldSchema(query, 9);
    await query(`MATCH (t:Takeaway) SET t.embedding = [${vector}],
      t.embeddingModel = 'text-embedding-3-small', t.embeddingTextHash = 'hash', t.factScore = 0.9
      CREATE (t)-[:REPEATS {probabilities: 'stored'}]->(:Takeaway {id: 'other'})`);
  });
  assert.throws(() => init(), /Expected Weft schema v10, found v9/);
  await withDb((query) => assertVersion(query, 9));
  init("--upgrade-v9");
  await withDb(async (query) => {
    await assertVersion(query, 10);
    assert.deepEqual(
      await query(`MATCH (t:Takeaway)-[r:REPEATS]->(other:Takeaway)
      RETURN t.embedding AS embedding, t.embeddingModel AS model, t.embeddingTextHash AS hash,
             t.factScore AS score, t.labels AS labels, r.probabilities AS probabilities,
             other.embedding AS missingEmbedding`),
      [
        {
          embedding: vector,
          model: "text-embedding-3-small",
          hash: "hash",
          score: 0.9,
          labels: null,
          probabilities: "stored",
          missingEmbedding: null,
        },
      ],
    );
    await query(
      `MATCH (t:Takeaway {id: 'other'}) SET t.embedding = [1.0, 0.0], t.labels = ['fact']`,
    );
    assert.deepEqual(
      await query(`MATCH (t:Takeaway {id: 'other'})
      RETURN t.embedding AS embedding, t.labels AS labels`),
      [{ embedding: [1, 0], labels: ["fact"] }],
    );
  });
});

test("v8 upgrade keeps old edges with null probabilities", async (t) => {
  const { init, withDb } = await fixture(t);
  await withDb(async (query) => {
    await seedOldSchema(query, 8);
    await assertFindingGraph(query);
    await query("CREATE (:Takeaway {id: 'a'}), (:Takeaway {id: 'b'})");
    for (const name of oldRelations) {
      await query(`MATCH (a:Takeaway {id: 't'}), (b:Takeaway {id: 'b'})
        CREATE (a)-[:${name}]->(b)`);
    }
  });
  for (const args of [[], ["--upgrade-v7"]])
    assert.throws(() => init(...args), /Expected Weft schema v10, found v8/);
  await withDb((query) => assertVersion(query, 8));

  init("--upgrade-v8");
  init();
  await withDb(async (query) => {
    await assertVersion(query, 10);
    for (const name of oldRelations) {
      assert.deepEqual(
        await query(`MATCH (:Takeaway {id: 't'})-[r:${name}]->(b:Takeaway)
          RETURN b.id AS target, r.probabilities AS probabilities`),
        [{ target: "b", probabilities: null }],
      );
    }
    assert.deepEqual(
      await query(
        "MATCH (:Finding {id: 'f'})-[:FINDING_EVIDENCE]->(e:Entry) RETURN e.id AS source",
      ),
      [{ source: "e" }],
    );
    await assertTakeawayRelations(query);
  });
});

test("v7 requires an explicit CLI upgrade and retains citations and vectors", async (t) => {
  const { init, withDb } = await fixture(t);
  await withDb(async (query) => {
    await seedOldSchema(query, 7);
    await query(`MATCH (t:Takeaway) SET t.embedding = [${vector}],
      t.embeddingModel = 'text-embedding-3-small', t.embeddingTextHash = 'hash'`);
  });
  assert.throws(
    () => init(),
    /Expected Weft schema v10, found v7\. No migration was run\./,
  );
  await withDb((query) => assertVersion(query, 7));

  init("--upgrade-v7");
  init();
  await withDb(async (query) => {
    await assertVersion(query, 10);
    assert.deepEqual(
      await query(`
        MATCH (t:Takeaway)-[:CITES]->(e:Entry)
        RETURN t.text AS takeaway, e.text AS source, t.embedding AS embedding,
               t.embeddingModel AS model, t.embeddingTextHash AS hash
      `),
      [
        {
          takeaway: "Takeaway text",
          source: "Source text",
          embedding: vector,
          model: "text-embedding-3-small",
          hash: "hash",
        },
      ],
    );
    await assertFindingGraph(query);
  });
});

for (const version of [4, 5, 6]) {
  test(`explicit v${version} upgrades still reach the current schema`, async (t) => {
    const { withDb } = await fixture(t);
    await withDb(async (query, connection) => {
      await seedOldSchema(query, version);
      await assert.rejects(
        ensureSchema(connection, { upgradeV7: true }),
        /No migration was run/,
      );
      await ensureSchema(connection, { [`upgradeV${version}`]: true });
      await assertVersion(query, 10);
      await assertFindingGraph(query);
      const tables = (await query("CALL show_tables() RETURN name")).map(
        ({ name }) => name,
      );
      for (const name of ["PREVIOUS", "SUPERSEDES", "CONFLICTS_WITH"])
        assert.ok(tables.includes(name));
      assert.deepEqual(
        await query(
          "MATCH (t:Takeaway) RETURN t.embedding AS embedding, t.embeddingModel AS model, t.embeddingTextHash AS hash",
        ),
        [{ embedding: null, model: null, hash: null }],
      );
    });
  });
}

test("a failed v7 migration rolls back new tables and keeps the old version", async (t) => {
  const { withDb } = await fixture(t);
  await withDb(async (query, connection) => {
    await seedOldSchema(query, 7);
    await query("CREATE REL TABLE RELATED_TO (FROM Entry TO Entry)");
    await assert.rejects(
      ensureSchema(connection, { upgradeV7: true }),
      /RELATED_TO/,
    );
  });
  await withDb(async (query) => {
    await assertVersion(query, 7);
    const tables = (await query("CALL show_tables() RETURN name")).map(
      ({ name }) => name,
    );
    assert.ok(tables.includes("RELATED_TO"));
    assert.ok(!tables.includes("Finding"));
    assert.ok(!tables.includes("FINDING_EVIDENCE"));
  });
});
