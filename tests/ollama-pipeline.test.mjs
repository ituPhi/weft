import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { extractTakeaways } from "../lib/pipeline/extract.mjs";
import { processReviewedBatch } from "../lib/pipeline/process-batch.mjs";

const plan = {
  provider: "ollama",
  endpoint: "http://127.0.0.1:11434",
  inference: { model: "local-infer", contextTokens: 8192 },
  embeddings: { model: "local-embed" },
  profile: "offline",
};
const inferenceDigest = "a".repeat(64);
const embeddingDigest = "b".repeat(64);
const claim = {
  text: "A reviewed claim",
  evidence: ["turn"],
  entities: ["guide"],
  openQuestions: [],
};

async function reviewedBatch(t) {
  const base = await mkdtemp(join(tmpdir(), "weft-ollama-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const manifestPath = join(base, "manifest.json");
  const sessions = [];
  for (const sessionId of ["first", "second"]) {
    const timestamp = "2026-01-01T00:00:00Z";
    const path = join(base, `${sessionId}.jsonl`);
    const transcript = `${sessionId}.transcript.json`;
    sessions.push({ sessionId, path, transcript });
    await writeFile(
      path,
      [
        { type: "session", version: 3, id: sessionId, cwd: base, timestamp },
        {
          type: "message",
          id: "turn",
          parentId: null,
          timestamp,
          message: { role: "user", content: sessionId },
        },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n"),
    );
    await writeFile(
      join(base, transcript),
      JSON.stringify([{ id: "turn", role: "user", text: sessionId }]),
    );
  }
  await writeFile(manifestPath, JSON.stringify({ project: base, sessions }));
  return {
    manifestPath,
    runDirectory: join(base, "run"),
    approved: true,
    plan,
  };
}

function mockOllama(t, onChat, { remote = false, retag = false } = {}) {
  let currentDigest = inferenceDigest;
  return t.mock.method(globalThis, "fetch", async (url, options) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.origin, plan.endpoint);
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.headers?.authorization, undefined);
    switch (endpoint.pathname) {
      case "/api/tags":
        return Response.json({
          models: [
            { name: "local-infer:latest", digest: currentDigest },
            { name: "local-embed:latest", digest: embeddingDigest },
          ],
        });
      case "/api/show":
        return Response.json({
          model_info: { "general.architecture": "test" },
          ...(remote && { remote_host: "ollama.com" }),
        });
      case "/api/embed": {
        const { model, input, truncate } = JSON.parse(options.body);
        assert.equal(model, "local-embed:latest");
        assert.equal(truncate, false);
        assert.deepEqual(input, [claim.text]);
        return Response.json({ model, embeddings: [[1, 0]] });
      }
      case "/api/chat": {
        const request = JSON.parse(options.body);
        assert.equal(request.model, "local-infer:latest");
        assert.equal(request.stream, false);
        assert.equal(request.truncate, false);
        assert.equal(request.options.num_ctx, plan.inference.contextTokens);
        assert.match(request.messages[0].content, /evidence/i);
        if (retag) currentDigest = embeddingDigest;
        return Response.json({
          model: request.model,
          done: true,
          done_reason: "stop",
          prompt_eval_count: 500,
          eval_count: 15,
          ...onChat(JSON.parse(request.messages[1].content)),
        });
      }
      default:
        assert.fail(`Unexpected Ollama route: ${endpoint.pathname}`);
    }
  });
}

const jsonMessage = (value) => ({
  message: { content: JSON.stringify(value) },
});

test("approved Ollama batch preserves evidence and provenance without inventing scores", async (t) => {
  const batch = await reviewedBatch(t);
  const configHome = join(batch.runDirectory, "..", "config");
  const { profile: activeProfile, ...configured } = plan;
  await mkdir(join(configHome, "weft"), { recursive: true });
  await writeFile(
    join(configHome, "weft", "config.json"),
    JSON.stringify({
      activeProfile,
      profiles: { [activeProfile]: configured },
    }),
  );
  const oldConfigHome = process.env.XDG_CONFIG_HOME;
  const oldKey = process.env.OPENAI_API_KEY;
  process.env.XDG_CONFIG_HOME = configHome;
  delete process.env.OPENAI_API_KEY;
  t.after(() => {
    if (oldConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = oldConfigHome;
    if (oldKey !== undefined) process.env.OPENAI_API_KEY = oldKey;
  });
  const stages = [];
  mockOllama(t, (input) => {
    if (Array.isArray(input)) {
      stages.push(`extract:${input[0].text}`);
      assert.deepEqual(input, [
        { id: "turn", role: "user", text: input[0].text },
      ]);
      return jsonMessage({ takeaways: [claim] });
    }
    if (input.takeaway) {
      stages.push(`classify:${input.evidence[0].text}`);
      assert.equal(input.takeaway, claim.text);
      assert.deepEqual(input.evidence, [
        { id: "turn", role: "user", text: input.evidence[0].text },
      ]);
      return jsonMessage({
        labels: ["fact"],
        scope: "project",
        scores: { fact: 1 },
      });
    }
    stages.push("relate");
    assert.deepEqual(input.A.evidence, [
      { id: "turn", role: "user", text: "first" },
    ]);
    assert.deepEqual(input.B.evidence, [
      { id: "turn", role: "user", text: "second" },
    ]);
    return jsonMessage({
      relation: "repeats",
      direction: "undetermined",
      confidence: 1,
    });
  });
  const { run } = await processReviewedBatch({ ...batch, plan: undefined });
  assert.deepEqual(stages, [
    "extract:first",
    "extract:second",
    "classify:first",
    "classify:second",
    "relate",
  ]);
  const read = (filename) =>
    readFile(join(run, filename), "utf8").then(JSON.parse);
  assert.deepEqual(await read("model-plan.json"), { ...plan, inferenceDigest });
  assert.deepEqual(await read("first/classified.json"), {
    takeaways: [{ ...claim, labels: ["fact"], scope: "project" }],
  });
  const { provider, profile, model, edges, checks } =
    await read("relationships.json");
  assert.deepEqual(
    { provider, profile, model },
    { provider: "ollama", profile: "offline", model: "local-infer" },
  );
  const [edge] = edges;
  assert.deepEqual(edges, [
    { from: "first/takeaway-1", to: "second/takeaway-1", relation: "repeats" },
  ]);
  assert.deepEqual(checks, [
    { a: edge.from, b: edge.to, ...edge, direction: "undetermined" },
  ]);
});

test("Ollama rejects a non-loopback endpoint, cloud tag, oversized input and local linkAgainst before fetch", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () =>
    assert.fail("Unexpected provider request"),
  );
  await assert.rejects(
    extractTakeaways("[]", { ...plan, endpoint: "http://example.org" }),
    /loopback/,
  );
  await assert.rejects(
    extractTakeaways("[]", {
      ...plan,
      inference: { ...plan.inference, model: "test:cloud" },
    }),
    /cloud/,
  );
  await assert.rejects(extractTakeaways("a".repeat(8192), plan), /truncation/);
  await assert.rejects(
    processReviewedBatch({ approved: true, plan, linkAgainst: "not-read" }),
    /linkAgainst/,
  );
  assert.equal(fetch.mock.callCount(), 0);
});

test("Ollama refuses remote aliases before sending evidence", async (t) => {
  const fetch = mockOllama(
    t,
    () => assert.fail("Sent evidence to a remote model"),
    { remote: true },
  );
  await assert.rejects(extractTakeaways("[]", plan), /verified as local/);
  assert.equal(fetch.mock.callCount(), 2);
});

test("Ollama cancels an oversized streamed HTTP response", async (t) => {
  let cancelled = false;
  const chunk = new Uint8Array(1024 * 1024);
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(chunk);
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
  );
  await assert.rejects(extractTakeaways("[]", plan), /HTTP size limit/);
  assert.equal(cancelled, true);
});

test("Ollama rejects chat output when its model tag changes during generation", async (t) => {
  mockOllama(t, () => jsonMessage({ takeaways: [] }), { retag: true });
  await assert.rejects(extractTakeaways("[]", plan), /changed during use/);
});

test("Ollama rejects length-limited output even when it parses as valid JSON", async (t) => {
  mockOllama(t, () => ({
    done_reason: "length",
    ...jsonMessage({ takeaways: [] }),
  }));
  await assert.rejects(extractTakeaways("[]", plan), /truncation/);
});
