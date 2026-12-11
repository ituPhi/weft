import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Connection, Database } from "@ladybugdb/core";
import { ensureSchema } from "../dist/schema.js";
import {
  createTakeawaySearch,
  generateTakeawayEmbeddings,
  validateTakeawayEmbedding,
} from "../dist/takeaway-search.js";
import { searchWeft, semanticSearchStatus } from "../lib/memory-query.mjs";

const endpoint = "http://127.0.0.1:11434";
const plan = {
  provider: "ollama",
  profile: "local",
  endpoint,
  inference: { model: "inference", contextTokens: 8192 },
  embeddings: { model: "embedding" },
};
const tag = "embedding:latest";
const digest = "a".repeat(64);
const otherDigest = "b".repeat(64);
const hash = (text) => createHash("sha256").update(text).digest("hex");
const localId = (width, manifest = digest) =>
  `ollama:sha256:${manifest}:${width}`;

function mockOllama(t, overrides = {}) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, endpoint);
    assert.equal(init.redirect, "error");
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path: url.pathname, body });
    if (url.pathname === "/api/tags") {
      assert.equal(body, undefined);
      return Response.json(
        overrides.tags?.() ?? { models: [{ name: tag, digest }] },
      );
    }
    assert.equal(init.method, "POST");
    assert.equal(body.model, tag);
    if (url.pathname === "/api/show")
      return Response.json(
        overrides.info ?? { model_info: { "general.architecture": "bert" } },
      );
    assert.equal(url.pathname, "/api/embed");
    assert.equal(body.truncate, false);
    assert.equal(Array.isArray(body.input), true);
    return (
      overrides.embed?.(body.input) ??
      Response.json({
        model: tag,
        embeddings: body.input.map(() => [1, 0.125]),
      })
    );
  });
  return calls;
}

test("local artifact embeddings bind full text, installed digest and dimension", async (t) => {
  const calls = mockOllama(t);
  const text = "Full input\nwith exact whitespace ";
  const [record] = await generateTakeawayEmbeddings([text], plan);
  assert.deepEqual(record, {
    embedding: [1, 0.125],
    embeddingModel: localId(2),
    embeddingTextHash: hash(text),
    embeddingDimensions: 2,
  });
  assert.deepEqual(validateTakeawayEmbedding(text, record), record);
  for (const invalid of [
    { ...record, embedding: [0, 0] },
    { ...record, embedding: [1, 0, 0] },
    { ...record, embeddingDimensions: 3 },
    { ...record, embeddingModel: "embedding:latest" },
  ]) {
    assert.throws(
      () => validateTakeawayEmbedding(text, invalid),
      /Invalid takeaway embedding/,
    );
  }
  assert.throws(
    () => validateTakeawayEmbedding(text.trim(), record),
    /Invalid takeaway embedding/,
  );
  assert.deepEqual(calls, [
    { path: "/api/tags", body: undefined },
    { path: "/api/tags", body: undefined },
    { path: "/api/show", body: { model: tag } },
    {
      path: "/api/embed",
      body: { model: tag, input: [text], truncate: false },
    },
    { path: "/api/tags", body: undefined },
  ]);
});

test("local generation fails closed on missing/remote models, changed tags, and bad responses", async (t) => {
  const cases = [
    [{ tags: () => ({ models: [] }) }, /installed local/, false],
    [{ info: {} }, /verified as local/, false],
    [
      { info: { remote_host: "https://ollama.com", remote_model: tag } },
      /verified as local/,
      false,
    ],
    [
      { embed: () => Response.json({ model: tag, embeddings: [[1, 0], [1]] }) },
      /same dimensions/,
      true,
    ],
    [
      {
        embed: () => Response.json({ model: "other", embeddings: [[1], [1]] }),
      },
      /unexpected embedding model/,
      true,
    ],
    [{ embed: () => new Response(null, { status: 400 }) }, /HTTP 400/, true],
  ];
  for (const [override, error, sent] of cases) {
    await t.test(String(error), async (st) => {
      const calls = mockOllama(st, override);
      await assert.rejects(
        generateTakeawayEmbeddings(["one", "two"], plan),
        error,
      );
      assert.equal(
        calls.some(({ path }) => path === "/api/embed"),
        sent,
      );
    });
  }
  for (const [when, stableChecks] of [
    ["before", 1],
    ["during", 2],
  ]) {
    await t.test(`retag ${when} generation`, async (st) => {
      let checks = 0;
      const calls = mockOllama(st, {
        tags: () => {
          const manifest = ++checks <= stableChecks ? digest : otherDigest;
          return { models: [{ model: tag, digest: `sha256:${manifest}` }] };
        },
      });
      await assert.rejects(
        generateTakeawayEmbeddings(["one"], plan),
        /changed during use/,
      );
      assert.equal(
        calls.some(({ path }) => path === "/api/embed"),
        when === "during",
      );
    });
  }
  await t.test("non-loopback origin", async (st) => {
    const calls = mockOllama(st);
    await assert.rejects(
      generateTakeawayEmbeddings(["one"], {
        ...plan,
        endpoint: "https://ollama.com",
      }),
      /loopback/,
    );
    assert.deepEqual(calls, []);
  });
});

test("search does not contact Ollama without potentially compatible embeddings", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-empty-local-search-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "scratch.lbdb");
  const db = new Database(path);
  const connection = new Connection(db);
  try {
    await ensureSchema(connection);
    const result = await connection.query(`
      CREATE (s:Session {id: 's', project: 'unindexed'}),
             (missing:Takeaway {id: 'missing', text: 'Not embedded'}),
             (hosted:Takeaway {id: 'hosted', text: 'Other provider',
               embedding: CAST([1,${"0,".repeat(1534)}0] AS FLOAT[]),
               embeddingModel: 'text-embedding-3-small',
               embeddingTextHash: '${hash("Other provider")}'}),
             (s)-[:HAS_TAKEAWAY]->(missing), (s)-[:HAS_TAKEAWAY]->(hosted)
    `);
    result.close();
  } finally {
    await connection.close();
    await db.close();
  }
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Ollama is down");
  });
  const search = createTakeawaySearch(path, plan);
  for (const [project, total] of [
    ["empty", 0],
    ["unindexed", 2],
  ]) {
    assert.deepEqual(await search.searchTakeaways({ project, query: "term" }), {
      hits: [],
      indexed: 0,
      total,
    });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("query and indexing use active Ollama without a key and isolate digest and dimensions", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-local-search-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "scratch.lbdb");
  for (const [key, value] of Object.entries({
    XDG_CONFIG_HOME: dir,
    WEFT_DB_PATH: path,
    WEFT_PROJECT: dir,
    WEFT_SEMANTIC_SEARCH: "1",
    OPENAI_API_KEY: undefined,
  })) {
    const original = process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const configDir = join(dir, "weft");
  await mkdir(configDir);
  const configPath = join(configDir, "config.json");
  const { profile, ...local } = plan;
  await writeFile(
    configPath,
    JSON.stringify({ activeProfile: profile, profiles: { local } }),
  );

  async function withDb(run) {
    const db = new Database(path);
    const connection = new Connection(db);
    try {
      return await run(connection);
    } finally {
      await connection.close();
      await db.close();
    }
  }
  await withDb(async (connection) => {
    await ensureSchema(connection);
    const result = await connection.query(`
      CREATE (s:Session {id: 's', project: ${JSON.stringify(dir)}}),
             (ok:Takeaway {id: 'ok', text: 'indexed'}),
             (s)-[:HAS_TAKEAWAY]->(ok)
    `);
    result.close();
  });

  const calls = mockOllama(t);
  assert.match(semanticSearchStatus(), /local Ollama/);
  const search = createTakeawaySearch(path);
  assert.deepEqual(await search.indexTakeaways(["ok"]), {
    indexed: 1,
    skipped: 0,
  });
  assert.deepEqual(await search.indexTakeaways(["ok"]), {
    indexed: 0,
    skipped: 1,
  });
  // Simulate older mixed data; read-only search still isolates valid hits but
  // indexing refuses to write into the mixed project, even for another ID.
  await withDb(async (connection) => {
    const result = await connection.query(`
      MATCH (s:Session {id: 's'})
      CREATE (width:Takeaway {id: 'width', text: 'width', embedding: CAST([1] AS FLOAT[]),
                  embeddingDimensions: 1, embeddingModel: '${localId(1)}', embeddingTextHash: '${hash("width")}'}),
             (digest:Takeaway {id: 'digest', text: 'digest', embedding: CAST([1, 0] AS FLOAT[]),
                  embeddingDimensions: 2, embeddingModel: '${localId(2, otherDigest)}', embeddingTextHash: '${hash("digest")}'}),
             (fresh:Takeaway {id: 'fresh', text: 'unindexed'}),
             (s)-[:HAS_TAKEAWAY]->(width), (s)-[:HAS_TAKEAWAY]->(digest), (s)-[:HAS_TAKEAWAY]->(fresh)
    `);
    result.close();
  });
  await assert.rejects(
    search.indexTakeaways(["fresh"]),
    /Incompatible embedding space/,
  );
  assert.deepEqual(await searchWeft("query", dir), {
    indexed: 1,
    total: 4,
    hits: [
      { sessionId: "s", takeawayId: "ok", text: "indexed", similarity: 1 },
    ],
  });
  assert.deepEqual(
    calls
      .filter(({ path }) => path === "/api/embed")
      .map(({ body }) => body.input),
    [["indexed"], ["query"]],
  );

  process.env.WEFT_SEMANTIC_SEARCH = "0";
  await assert.rejects(
    searchWeft("query", dir),
    /disabled by WEFT_SEMANTIC_SEARCH/,
  );
  process.env.WEFT_SEMANTIC_SEARCH = "1";
  await writeFile(configPath, "{");
  const callCount = calls.length;
  process.env.OPENAI_API_KEY = "must-not-use";
  await assert.rejects(searchWeft("query", dir), /configuration/);
  await assert.rejects(search.indexTakeaways(["ok"]), /configuration/);
  await assert.rejects(
    generateTakeawayEmbeddings(["indexed"]),
    /configuration/,
  );
  assert.equal(calls.length, callCount);
});
