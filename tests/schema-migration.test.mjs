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
    `CREATE NODE TABLE Takeaway (id STRING PRIMARY KEY, text STRING${
      version === 7
        ? ", embedding FLOAT[1536], embeddingModel STRING, embeddingTextHash STRING"
        : ""
    })`,
  );
  await query("CREATE REL TABLE CITES (FROM Takeaway TO Entry)");
  if (version >= 5)
    await query("CREATE REL TABLE PREVIOUS (FROM Entry TO Entry)");
  if (version >= 6) {
    await query("CREATE REL TABLE SUPERSEDES (FROM Takeaway TO Takeaway)");
    await query("CREATE REL TABLE CONFLICTS_WITH (FROM Takeaway TO Takeaway)");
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

test("fresh init creates the v8 finding graph", async (t) => {
  const { init, withDb } = await fixture(t);
  init();
  await withDb(async (query) => {
    await assertVersion(query, 8);
    await query("CREATE (:Entry {id: 'e'}), (:Entry {id: 'other'})");
    await assertFindingGraph(query);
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
    /Expected Weft schema v8, found v7\. No migration was run\./,
  );
  await withDb((query) => assertVersion(query, 7));

  init("--upgrade-v7");
  init();
  await withDb(async (query) => {
    await assertVersion(query, 8);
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
      await assertVersion(query, 8);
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
