import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  takeawayRelationTypes,
  validateRelationProbabilities,
} from "../lib/takeaway-relations.mjs";
import "./fixtures/isolated-model-config.mjs";

const distribution = {
  adds_detail: 0.04,
  answers_open_question: 0.06,
  corrects: 0.08,
  supersedes: 0.1,
  conflicts_with: 0.12,
  repeats: 0.21,
  no_supported_link: 0.38,
};
const wire = Object.entries(distribution).map(([value, probability]) => ({
  value,
  probability,
}));

test("validates complete wire probabilities without renormalizing", () => {
  assert.deepEqual(takeawayRelationTypes, {
    adds_detail: "ADDS_DETAIL",
    answers_open_question: "ANSWERS",
    corrects: "CORRECTS",
    supersedes: "SUPERSEDES",
    conflicts_with: "CONFLICTS_WITH",
    repeats: "REPEATS",
  });
  assert.deepEqual(validateRelationProbabilities(wire), distribution);
  assert.deepEqual(validateRelationProbabilities(distribution), distribution);
  for (const bad of [
    undefined,
    { ...distribution, other: 0 },
    wire.slice(1),
    [...wire.slice(1), wire[1]],
    ...[null, { value: "other", probability: 0 }].map((entry) => [
      entry,
      ...wire.slice(1),
    ]),
    ...[-0.1, 1.1, NaN, Infinity, "0.04", null].map((probability) => [
      { ...wire[0], probability },
      ...wire.slice(1),
    ]),
  ]) {
    assert.throws(() => validateRelationProbabilities(bad), /probabilities/);
  }
});

test("relationship judge preserves supported and rejected decisions and preflights evidence", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "weft-relations-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const run = join(base, "run");
  const cases = join(base, "cases.json");
  const save = (path, value) => writeFile(path, JSON.stringify(value));
  const earlier = { text: "Earlier claim", evidence: ["turn"] };
  const later = { text: "Later claim", evidence: ["turn"] };
  const classified = (id) => join(run, id, "classified.json");
  for (const [id, takeaways] of [
    ["earlier", [earlier]],
    ["later", [later, later]],
  ]) {
    await mkdir(join(run, id), { recursive: true });
    await save(classified(id), { takeaways });
    await save(join(base, `${id}.json`), [
      { id: "turn", role: "user", text: `${id} evidence` },
    ]);
  }
  await save(join(base, "manifest.json"), {
    sessions: ["earlier", "later"].map((sessionId) => ({
      sessionId,
      transcript: `${sessionId}.json`,
    })),
  });
  await save(cases, [
    ["earl", 1, "lat", 1, "repeats"],
    ["earl", 1, "lat", 2, "no_supported_link"],
  ]);
  const script = new URL(
    "../scripts/test-session-relationships.mjs",
    import.meta.url,
  );
  function judge(stub) {
    return spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(stub)}`,
        script.pathname,
        run,
        cases,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, OPENAI_API_KEY: "stub", WEFT_USAGE_LOG: "" },
      },
    );
  }
  const success = judge(`
    import assert from 'node:assert/strict';
    globalThis.fetch = async (_, { body }) => {
      const { input, questions } = JSON.parse(body);
      const { A, B } = JSON.parse(input);
      assert.deepEqual(A.evidence.map((turn) => turn.id), ['turn']);
      assert.deepEqual(B.evidence.map((turn) => turn.id), ['turn']);
      assert.equal(questions[0].choices.length, 7);
      assert.match(questions[0].instructions, /Separate occurrences/);
      assert.match(questions[0].instructions, /proposal does not supersede/);
      assert.match(questions[0].instructions, /ambiguous/);
      const choice = B.ref.endsWith('-1') ? 'repeats' : 'no_supported_link';
      return { ok: true, json: async () => ({ answers: [{
        name: 'relation', type: 'choice', choice, confidence: 0.7, probabilities: ${JSON.stringify(wire)}
      }] }) };
    };
  `);
  assert.equal(success.status, 0, success.stderr);
  const { edges, checks, nominations } = JSON.parse(
    await readFile(join(run, "relationships.json"), "utf8"),
  );
  const supported = {
    from: "later/takeaway-1",
    relation: "repeats",
    to: "earlier/takeaway-1",
    probabilities: distribution,
  };
  assert.equal(nominations, undefined);
  assert.deepEqual(edges, [supported]);
  assert.deepEqual(checks, [
    { ...supported, expected: "repeats", confidence: 0.7 },
    {
      ...supported,
      from: "later/takeaway-2",
      relation: "no_supported_link",
      expected: "no_supported_link",
      confidence: 0.7,
    },
  ]);

  // The manifest no longer names the approved session or carries source metadata.
  await mkdir(join(run, "removed-session"));
  for (const artifact of [
    "review-lock.json",
    "removed-session/approved.transcript.json",
  ]) {
    const path = join(run, artifact);
    await save(path, {});
    const failure = judge(
      `globalThis.fetch = () => { throw Error('Unexpected fetch'); };`,
    );
    assert.equal(failure.status, 1);
    assert.match(
      failure.stderr,
      /Transcript-only replay cannot use an approved run/,
    );
    assert.doesNotMatch(failure.stderr, /Unexpected fetch/);
    await rm(path);
  }

  const validAnswer = {
    name: "relation",
    type: "choice",
    choice: "repeats",
    probabilities: wire,
  };
  for (const answers of [
    [{ ...validAnswer, name: "other" }],
    [validAnswer, validAnswer],
  ]) {
    const failure = judge(
      `globalThis.fetch = async () => ({ ok: true, json: async () => ({ answers: ${JSON.stringify(answers)} }) });`,
    );
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /Missing valid relation decision/);
  }

  for (const evidence of [[], "turn", [null], ["undocumented"]]) {
    await save(classified("later"), {
      takeaways: [later, { ...later, evidence }],
    });
    const failure = judge(
      `globalThis.fetch = () => { throw Error('Unexpected fetch'); };`,
    );
    assert.equal(failure.status, 1);
    assert.match(
      failure.stderr,
      /(?:Invalid evidence references|Broken evidence reference): later\/takeaway-2/,
    );
    assert.doesNotMatch(failure.stderr, /Unexpected fetch/);
  }

  await save(classified("later"), { takeaways: [later, later] });
  await save(join(base, "later.json"), [{ id: "turn" }]);
  const failure = judge(
    `globalThis.fetch = () => { throw Error('Unexpected fetch'); };`,
  );
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /Invalid cited turn: later\/takeaway-1/);
  assert.doesNotMatch(failure.stderr, /Unexpected fetch/);
});

test("automatic relationship replay uses saved vectors and never falls back", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "weft-auto-relations-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const run = join(base, "run");
  const project = "/synthetic/replay";
  const save = (path, value) => writeFile(path, JSON.stringify(value));
  const sessions = [];
  const vector = (text) => ({
    embedding: [1, ...Array(1535).fill(0)],
    embeddingModel: "text-embedding-3-small",
    embeddingTextHash: createHash("sha256").update(text).digest("hex"),
  });
  for (const [index, sessionId] of ["earlier", "later", "empty"].entries()) {
    const path = join(base, `${sessionId}.jsonl`);
    const timestamp = `2026-01-0${index + 1}T12:00:00Z`;
    const text = `${sessionId} text`;
    await writeFile(
      path,
      `${[
        { type: "session", version: 3, id: sessionId, cwd: project, timestamp },
        {
          type: "message",
          id: "turn",
          parentId: null,
          timestamp,
          message: { role: "user", content: text },
        },
      ]
        .map(JSON.stringify)
        .join("\n")}\n`,
    );
    const transcript = `${sessionId}.transcript.json`;
    await save(join(base, transcript), [{ id: "turn", role: "user", text }]);
    sessions.push({ sessionId, path, transcript });
    await mkdir(join(run, sessionId), { recursive: true });
    await save(join(run, sessionId, "classified.json"), {
      takeaways: sessionId === "empty" ? [] : [{ text, evidence: ["turn"] }],
    });
  }
  await save(join(base, "manifest.json"), { project, sessions });
  const script = new URL(
    "../scripts/test-session-relationships.mjs",
    import.meta.url,
  );
  const judge = (stub) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(stub)}`,
        script.pathname,
        run,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, OPENAI_API_KEY: "stub", WEFT_USAGE_LOG: "" },
      },
    );
  const noFetch = `globalThis.fetch = () => { throw Error('Unexpected fetch'); };`;
  const missing = judge(noFetch);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Cannot load .*embeddings\.json.*ENOENT/);
  const laterPath = join(run, "later", "embeddings.json");
  await save(join(run, "earlier", "embeddings.json"), {
    embeddings: [vector("earlier text")],
  });
  await save(laterPath, { embeddings: [vector("stale text")] });
  const stale = judge(noFetch);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /Invalid takeaway embedding/);
  await save(laterPath, { embeddings: [vector("later text")] });
  const success = judge(
    `globalThis.fetch = async () => ({ ok: true, json: async () => ({ answers: [
      { name: 'relation', type: 'choice', choice: 'repeats', probabilities: ${JSON.stringify(wire)} },
      { name: 'direction', type: 'choice', choice: 'undetermined' },
    ] }) });`,
  );
  assert.equal(success.status, 0, success.stderr);
  const result = JSON.parse(
    await readFile(join(run, "relationships.json"), "utf8"),
  );
  assert.deepEqual(result.nominations, [
    { from: "earlier/takeaway-1", to: "later/takeaway-1", similarity: 1 },
    { from: "later/takeaway-1", to: "earlier/takeaway-1", similarity: 1 },
  ]);
  assert.equal(result.checks.length, 1);
  assert.equal(result.checks[0].direction, "undetermined");
  assert.equal(result.edges.length, 1);
  assert.equal(result.edges[0].from, "earlier/takeaway-1");
  assert.equal(result.edges[0].to, "later/takeaway-1");
});
