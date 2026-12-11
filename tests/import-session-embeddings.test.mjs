import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Database, Connection } from "@ladybugdb/core";
import { loadReviewedSession } from "../lib/session-source.mjs";

const importer = fileURLToPath(
  new URL("../scripts/import-session-graph.mjs", import.meta.url),
);
const json = (file, value) => writeFile(file, JSON.stringify(value));
const hash = (text) => createHash("sha256").update(text).digest("hex");

async function fixture(t, takeawaysBySession, timestamps = {}) {
  const dir = await mkdtemp(join(tmpdir(), "weft-import-embeddings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = join(dir, "run");
  const dbPath = join(dir, "graph.lbdb");
  const sessions = [];
  const data = {};
  const results = {};
  for (const [id, texts] of Object.entries(takeawaysBySession)) {
    const timestamp = timestamps[id] ?? "2026-01-01T00:00:00Z";
    const path = join(dir, `${id}.jsonl`);
    const transcript = `${id}.transcript.json`;
    const text = `${id} evidence`;
    const result = {
      takeaways: texts.map((text) => ({
        text,
        entities: [],
        openQuestions: [],
        scope: "project",
        scores: { event: 0, fact: 1, howTo: 0, preference: 0 },
        evidence: ["entry"],
      })),
    };
    await mkdir(join(run, id), { recursive: true });
    await writeFile(
      path,
      [
        { type: "session", version: 3, id, cwd: dir, timestamp },
        {
          type: "message",
          id: "entry",
          parentId: null,
          timestamp,
          message: { role: "user", content: text },
        },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n"),
    );
    await json(join(dir, transcript), [{ id: "entry", role: "user", text }]);
    results[id] = result;
    await json(join(run, id, "result.json"), result);
    const session = { sessionId: id, path, transcript };
    sessions.push(session);
    const { blocks } = await loadReviewedSession(dir, dir, session);
    data[id] = {
      fingerprint: hash(JSON.stringify([blocks, result])),
      records: texts.map((text, i) => ({
        embedding: Array.from({ length: 1536 }, (_, j) => (j === i ? 1 : 0)),
        embeddingModel: "text-embedding-3-small",
        embeddingTextHash: hash(text),
      })),
    };
  }
  const select = (...ids) =>
    json(join(dir, "manifest.json"), {
      project: dir,
      sessions: sessions.filter(({ sessionId }) => ids.includes(sessionId)),
    });
  await select(...Object.keys(takeawaysBySession));
  await json(join(run, "relationships.json"), { edges: [] });
  return {
    data,
    select,
    result: (id, update) =>
      json(join(run, id, "result.json"), update(structuredClone(results[id]))),
    crossLinks: (checks, project = dir) =>
      json(join(run, "cross-links.json"), { project, checks }),
    embeddings: (id, records = data[id].records) =>
      json(join(run, id, "embeddings.json"), { embeddings: records }),
    load: () =>
      spawnSync(process.execPath, [importer, run, dbPath], {
        encoding: "utf8",
      }),
    query: async (sql) => {
      const db = new Database(dbPath);
      const conn = new Connection(db);
      try {
        const result = await conn.query(sql);
        try {
          return await result.getAll();
        } finally {
          result.close();
        }
      } finally {
        await conn.close();
        await db.close();
      }
    },
  };
}

test("cross-link checks validate both snapshots, roll back the batch, and replay without duplicating edges", async (t) => {
  const early = "2026-01-01T00:00:00Z";
  const late = "2026-01-02T00:00:00Z";
  const f = await fixture(
    t,
    { old: ["Earlier"], next: ["Later", "Another"] },
    { next: late },
  );
  await f.embeddings("old");
  await f.embeddings("next");
  await f.select("old");
  assertImported(f);
  await f.select("next");

  const evidence = (id, timestamp) => [
    { entryId: "entry", role: "user", text: `${id} evidence`, timestamp },
  ];
  const check = {
    fromId: "next/takeaway-1",
    fromText: "Later",
    fromEvidence: evidence("next", late),
    toId: "old/takeaway-1",
    toText: "Earlier",
    toEvidence: evidence("old", early),
    relation: "repeats",
    probabilities: {
      repeats: 1,
      adds_detail: 0,
      answers_open_question: 0,
      corrects: 0,
      supersedes: 0,
      conflicts_with: 0,
      no_supported_link: 0,
    },
  };
  const edgeQuery = `MATCH (a:Takeaway)-[r]->(b:Takeaway)
    RETURN a.id AS source, b.id AS target, label(r) AS relation, r.probabilities AS probabilities`;
  const cases = [
    [check, /Duplicate cross-link/],
    [{ ...check, fromText: "Changed" }, /Changed takeaway text/],
    [
      { ...check, toEvidence: [{ ...check.toEvidence[0], text: "Changed" }] },
      /Changed evidence/,
    ],
    [{ ...check, fromEvidence: [] }, /Changed evidence/],
    [{ ...check, relation: "invalid" }, /Unknown relation/],
    [
      { ...check, probabilities: { repeats: 1 } },
      /complete relation probabilities/,
    ],
    [
      {
        ...check,
        toId: "next/takeaway-2",
        toText: "Another",
        toEvidence: check.fromEvidence,
      },
      /distinct sessions/,
    ],
    [
      {
        ...check,
        fromId: check.toId,
        fromText: check.toText,
        fromEvidence: check.toEvidence,
        toId: check.fromId,
        toText: check.fromText,
        toEvidence: check.fromEvidence,
      },
      /later-to-earlier/,
    ],
  ];
  for (const [bad, diagnostic] of cases) {
    await f.crossLinks([check, bad]);
    const result = f.load();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /cross-links\.json/);
    assert.match(result.stderr, diagnostic);
    assert.deepEqual(await f.query(edgeQuery), []);
    assert.deepEqual(await f.query("MATCH (s:Session) RETURN s.id AS id"), [
      { id: "old" },
    ]);
  }

  await f.crossLinks([check], "/another/project");
  const wrongProject = f.load();
  assert.equal(wrongProject.status, 1, wrongProject.stderr);
  assert.match(wrongProject.stderr, /Expected the import project/);
  await f.select("old", "next");
  await f.crossLinks([check]);
  const bothInRun = f.load();
  assert.equal(bothInRun.status, 1, bothInRun.stderr);
  assert.match(bothInRun.stderr, /one run endpoint/);
  await f.select("next");

  const unsupported = {
    ...check,
    fromId: "next/takeaway-2",
    fromText: "Another",
    relation: "no_supported_link",
    probabilities: { ...check.probabilities, repeats: 0, no_supported_link: 1 },
  };
  await f.crossLinks([check, unsupported]);
  assertImported(f);
  const [edge] = await f.query(edgeQuery);
  assert.deepEqual(edge, {
    source: check.fromId,
    target: check.toId,
    relation: "REPEATS",
    probabilities: JSON.stringify(check.probabilities),
  });
  assertImported(f);
  assert.deepEqual(await f.query(edgeQuery), [edge]);
  await f.crossLinks([{ ...check, relation: "corrects" }]);
  const conflict = f.load();
  assert.equal(conflict.status, 1, conflict.stderr);
  assert.match(conflict.stderr, /Conflicting imported cross-link/);
  assert.deepEqual(await f.query(edgeQuery), [edge]);
});

const stored = `MATCH (s:Session)-[:HAS_TAKEAWAY]->(t:Takeaway)
  RETURN t.id AS id, s.fingerprint AS fingerprint, t.embedding AS embedding,
         t.embeddingModel AS embeddingModel, t.embeddingTextHash AS embeddingTextHash ORDER BY id`;

function assertImported(f) {
  const result = f.load();
  assert.equal(result.status, 0, result.stderr);
}

test("import stores embeddings and replay repairs them without changing legacy fingerprints", async (t) => {
  const f = await fixture(t, {
    filled: ["One takeaway", "Another takeaway"],
    empty: [],
  });
  await f.embeddings("filled");
  assertImported(f);
  const expected = f.data.filled.records.map((record, i) => ({
    id: `filled/takeaway-${i + 1}`,
    fingerprint: f.data.filled.fingerprint,
    ...record,
  }));
  assert.deepEqual(await f.query(stored), expected);
  assert.deepEqual(
    await f.query("MATCH (s:Session) RETURN s.id AS id ORDER BY id"),
    [{ id: "empty" }, { id: "filled" }],
  );
  await f.query(`MATCH (t:Takeaway {id:'filled/takeaway-1'})
    SET t.embedding = NULL, t.embeddingModel = NULL, t.embeddingTextHash = NULL`);
  await f.query(`MATCH (a:Takeaway {id:'filled/takeaway-1'}), (b:Takeaway {id:'filled/takeaway-2'})
    SET a.embedding = b.embedding, b.embeddingTextHash = 'stale'`);
  assertImported(f);
  assert.deepEqual(await f.query(stored), expected);
  assertImported(f);
  assert.deepEqual(await f.query(stored), expected);
});

test("local labels and short vectors persist; a project cannot mix embedding spaces", async (t) => {
  const f = await fixture(t, { first: ["First", "Second"], next: ["Third"] });
  const local = (record, digest = "a", embedding = [1, 0, 0]) => ({
    ...record,
    embedding,
    embeddingDimensions: embedding.length,
    embeddingModel: `ollama:sha256:${digest.repeat(64)}:${embedding.length}`,
  });
  const record = f.data.next.records[0];
  const first = f.data.first.records.map((r) => local(r));
  await f.result("first", (result) => {
    for (const [i, takeaway] of result.takeaways.entries()) {
      delete takeaway.scores;
      takeaway.labels = i ? [] : ["fact", "howTo"];
    }
    return result;
  });
  await f.embeddings("first", first);
  await f.embeddings("next");
  const mixed = f.load();
  assert.equal(mixed.status, 1, mixed.stderr);
  assert.match(mixed.stderr, /Incompatible embedding space/);
  assert.deepEqual(await f.query(stored), []);
  await f.select("first");
  assertImported(f);
  assertImported(f);
  const [row, empty] = await f.query(`MATCH (t:Takeaway)
    RETURN t.embedding AS vector, t.embeddingModel AS model,
      t.embeddingDimensions AS dimensions, t.labels AS labels,
      [t.eventScore,t.factScore,t.howToScore,t.preferenceScore] AS scores ORDER BY t.id`);
  assert.deepEqual(row, {
    vector: [1, 0, 0],
    model: first[0].embeddingModel,
    dimensions: 3,
    labels: ["fact", "howTo"],
    scores: [null, null, null, null],
  });
  assert.deepEqual(empty.labels, []);

  const persisted = await f.query(stored);
  await f.embeddings(
    "first",
    first.map((r) => local(r, "b")),
  );
  const incompatibleReplay = f.load();
  assert.equal(incompatibleReplay.status, 1, incompatibleReplay.stderr);
  assert.match(incompatibleReplay.stderr, /Incompatible embedding space/);
  await f.select("next");
  for (const incompatible of [
    record,
    local(record, "b"),
    local(record, "a", [1, 0]),
  ]) {
    await f.embeddings("next", [incompatible]);
    const result = f.load();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Incompatible embedding space/);
  }
  assert.deepEqual(await f.query(stored), persisted);
  await f.embeddings("next", [{ ...local(record), embeddingDimensions: 4 }]);
  const badDimensions = f.load();
  assert.equal(badDimensions.status, 1, badDimensions.stderr);
  assert.match(badDimensions.stderr, /embeddingDimensions/);
  assert.deepEqual(await f.query(stored), persisted);
  await f.embeddings("next", [{ ...local(record), embeddingDimensions: 3 }]);
  assertImported(f);
  assert.deepEqual(
    await f.query(`MATCH (t:Takeaway {id: 'next/takeaway-1'})
    RETURN t.labels AS labels, t.factScore AS score`),
    [{ labels: null, score: 1 }],
  );
});

test("classification requires valid scores or unique known labels, never both", async (t) => {
  const f = await fixture(t, { one: ["First"] });
  await f.embeddings("one");
  for (const [fields, diagnostic] of [
    [{ labels: ["fact"], scores: null }, /labels or scores, not both/],
    [{ labels: ["fact", "fact"] }, /unique takeaway labels/],
    [{ labels: ["unknown"] }, /unique takeaway labels/],
    [{ labels: null }, /unique takeaway labels/],
    [{}, /scores\.event/],
    [{ scores: { event: 2 } }, /scores\.event/],
  ]) {
    await f.result("one", (result) => {
      delete result.takeaways[0].scores;
      Object.assign(result.takeaways[0], fields);
      return result;
    });
    const failed = f.load();
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, diagnostic);
    assert.deepEqual(await f.query(stored), []);
  }
});

test("missing, mismatched, malformed and stale embeddings roll back earlier sessions", async (t) => {
  const f = await fixture(t, {
    first: ["First takeaway"],
    second: ["Second takeaway"],
  });
  await f.embeddings("first");
  const [record] = f.data.second.records;
  const cases = [
    ["missing", undefined, /ENOENT/],
    ["mismatched", [], /Expected 1 embedding records/],
    ["malformed", [null], /Takeaway 1/],
    [
      "stale",
      [{ ...record, embeddingTextHash: hash("Old takeaway") }],
      /Takeaway 1/,
    ],
  ];
  for (const [name, records, diagnostic] of cases) {
    await t.test(name, async () => {
      if (records !== undefined) await f.embeddings("second", records);
      const result = f.load();
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /second[/\\]embeddings\.json/);
      assert.match(result.stderr, diagnostic);
      assert.match(
        result.stderr,
        /embed-run-takeaways\.mjs <run-directory> --approve/,
      );
      for (const label of ["Session", "Entry", "Takeaway"])
        assert.deepEqual(
          await f.query(`MATCH (n:${label}) RETURN n.id AS id`),
          [],
        );
    });
  }
});
