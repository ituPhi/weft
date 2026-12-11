import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import plugin from "../extensions/opencode/weft-plugin.mjs";
import "./fixtures/isolated-model-config.mjs";

const script = (name) =>
  fileURLToPath(new URL(`../scripts/${name}.mjs`, import.meta.url));

test("OpenCode reads imported Pi evidence from the session checkout only", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-opencode-query-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const key of [
    "WEFT_DB_PATH",
    "WEFT_PROJECT",
    "WEFT_SEMANTIC_SEARCH",
    "OPENAI_API_KEY",
  ]) {
    const previous = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const repo = join(dir, "repo"),
    other = join(dir, "other"),
    nested = join(repo, "src");
  for (const cwd of [repo, other]) {
    execFileSync("git", ["init", "-q", cwd]);
    execFileSync(process.execPath, [script("weft"), "init"], { cwd });
  }
  await mkdir(nested);
  const run = join(dir, "run"),
    sessionId = "pi-fixture",
    id = "msg1",
    timestamp = "2026-01-01T00:00:00Z";
  const text = "Use integer cents when comparing prices.";
  const reviewed = { id, role: "user", text };
  const path = join(dir, "pi.jsonl"),
    transcript = "review.transcript.json";
  const json = (file, value) => writeFile(file, JSON.stringify(value));
  await mkdir(join(run, sessionId), { recursive: true });
  await writeFile(
    path,
    [
      { type: "session", version: 3, id: sessionId, cwd: repo, timestamp },
      {
        type: "message",
        id,
        parentId: null,
        timestamp,
        message: { role: "user", content: text },
      },
    ]
      .map((row) => JSON.stringify(row))
      .join("\n"),
  );
  await json(join(dir, "manifest.json"), {
    project: repo,
    sessions: [{ sessionId, path, transcript }],
  });
  await json(join(dir, transcript), [reviewed]);
  await json(join(run, "relationships.json"), { edges: [] });
  await json(join(run, sessionId, "result.json"), {
    takeaways: [
      {
        text,
        scope: "project",
        evidence: [id],
        entities: [],
        openQuestions: [],
        scores: { event: 0, fact: 1, howTo: 0, preference: 0 },
      },
    ],
  });
  // Synthetic, local fixture; no embedding or other model calls.
  await json(join(run, sessionId, "embeddings.json"), {
    embeddings: [
      {
        embedding: [1, ...Array(1535).fill(0)],
        embeddingModel: "text-embedding-3-small",
        embeddingTextHash: createHash("sha256").update(text).digest("hex"),
      },
    ],
  });
  execFileSync(process.execPath, [script("import-session-graph"), run], {
    cwd: repo,
  });

  const integration = await plugin();
  const { tool } = integration;
  const question = "What did we decide?";
  const vector = [1, ...Array(1535).fill(0)];
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/embeddings");
    assert.equal(options.headers.authorization, "Bearer mock-key");
    assert.deepEqual(JSON.parse(options.body).input, [question]);
    return Response.json({
      model: "text-embedding-3-small",
      data: [{ index: 0, embedding: vector }],
    });
  });
  const call = (args, directory = nested) =>
    tool.weft_query.execute(args, { directory, worktree: repo });
  assert.match(await call({}), /unavailable without OPENAI_API_KEY.*cypher/i);
  await assert.rejects(call({ query: question }), /OPENAI_API_KEY.*cypher/);
  process.env.OPENAI_API_KEY = "mock-key";
  const system = [];
  await integration["experimental.chat.system.transform"]({}, { system });
  assert.match(system.join("\n"), /semantic search is enabled/i);
  assert.match(system.join("\n"), /load the weft-memory skill/);
  assert.match(await call({}), /semantic search is enabled/i);
  const lookup = { cypher: "MATCH (t:Takeaway) RETURN t.id AS id" };
  const [{ id: takeawayId }] = JSON.parse(await call(lookup)).rows;
  const evidence = { evidenceFor: [takeawayId] };
  assert.deepEqual(JSON.parse(await call(evidence)), {
    rows: [
      {
        takeawayId,
        sessionId,
        entryId: id,
        role: "user",
        excerpt: text,
        excerptTruncated: false,
      },
    ],
    truncated: false,
  });
  assert.deepEqual(JSON.parse(await call(evidence, other)).rows, []);
  assert.deepEqual(JSON.parse(await call(lookup, other)).rows, []);
  await assert.rejects(
    call({ cypher: "MATCH (t:Takeaway) SET t.text = 'changed' RETURN t.text" }),
  );
  assert.deepEqual(
    JSON.parse(
      await call({ cypher: "MATCH (t:Takeaway) RETURN t.text AS text" }),
    ).rows,
    [{ text }],
  );
  assert.equal(fetch.mock.callCount(), 0);
  const result = JSON.parse(await call({ query: question }));
  assert.equal(result.indexed, 1);
  assert.equal(result.total, 1);
  assert.equal(result.hits[0].takeawayId, takeawayId);
  assert.deepEqual(JSON.parse(await call({ query: question }, other)), {
    indexed: 0,
    total: 0,
    hits: [],
  });
  assert.equal(fetch.mock.callCount(), 1);

  for (const key of ["WEFT_DB_PATH", "WEFT_PROJECT"]) {
    process.env[key] =
      key === "WEFT_DB_PATH" ? join(repo, ".git/weft/memory.lbdb") : repo;
    await assert.rejects(call(evidence, other), /unset/i);
    await assert.rejects(call({ query: question }), /unset/i);
    delete process.env[key];
  }
  assert.equal(fetch.mock.callCount(), 1);
});
