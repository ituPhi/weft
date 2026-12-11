import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  judgeBatchRelationships,
  prepareSemanticBatch,
} from "../lib/pipeline/relationships.mjs";
import { takeawayRelationTypes } from "../lib/takeaway-relations.mjs";
import "./fixtures/isolated-model-config.mjs";

const run = "/not-read/scratch";
const ref = (sessionId) => `${sessionId}/takeaway-1`;
const hash = (text) => createHash("sha256").update(text).digest("hex");

function session(sessionId, days, [x, y] = [2, 0]) {
  const entries = days.map((day) => ({
    id: `turn-${day}`,
    timestamp: `2026-01-${day}T00:00:00Z`,
  }));
  const embedding = Array(1536).fill(0);
  embedding[0] = x;
  embedding[1] = y;
  return {
    sessionId,
    reviewed: {
      entries,
      blocks: entries.map(({ id }) => ({ id, role: "user", text: id })),
    },
    takeaways: [
      { text: sessionId, evidence: entries.map(({ id }) => id).reverse() },
    ],
    embeddings: [
      {
        embedding,
        embeddingModel: "text-embedding-3-small",
        embeddingTextHash: hash(sessionId),
      },
    ],
  };
}

function probabilitiesFor(relation) {
  return [...Object.keys(takeawayRelationTypes), "no_supported_link"].map(
    (value) => ({ value, probability: Number(value === relation) }),
  );
}

function mockLuna(t, respond) {
  const log = process.env.WEFT_USAGE_LOG;
  delete process.env.WEFT_USAGE_LOG;
  t.after(() => {
    if (log !== undefined) process.env.WEFT_USAGE_LOG = log;
  });
  return t.mock.method(globalThis, "fetch", async (url, { body }) => {
    assert.equal(url, "https://api.openai.com/v1/decisions");
    const { model, input, questions, ...extras } = JSON.parse(body);
    assert.equal(model, "gpt-6-luna");
    assert.equal(questions[0].name, "relation");
    assert.deepEqual(extras, {});
    assert.deepEqual(
      questions.map(({ name }) => name),
      ["relation", "direction"],
    );
    const { relation, direction } = respond(JSON.parse(input));
    return {
      ok: true,
      json: async () => ({
        answers: [
          {
            name: "relation",
            type: "choice",
            choice: relation,
            probabilities: probabilitiesFor(relation),
            confidence: 0.8,
          },
          { name: "direction", type: "choice", choice: direction },
        ],
      }),
    };
  });
}

test("pure preview ranks across overlaps and missing times, breaks cosine ties by ID, and excludes its own session", (t) => {
  const fetch = mockLuna(t, () => assert.fail("Luna must not be called"));
  const source = session("source", ["01", "03"]);
  delete source.reviewed.entries;
  source.takeaways.push(source.takeaways[0]);
  source.embeddings.push(source.embeddings[0]);
  const sessions = [
    source,
    session("tie-c", ["01", "02"], [3, 4]),
    session("largest-dot", ["01", "02"], [60, 110]),
    session("tie-b", ["02", "03"], [6, -8]),
    session("best", ["03"], [10, 0]),
    session("tie-a", ["01", "02"], [9, 12]),
  ];
  const preview = prepareSemanticBatch(sessions);
  assert.deepEqual(prepareSemanticBatch([...sessions].reverse()), preview);
  assert.equal(preview.nominations.length, 3 * 7);
  for (const from of [ref("source"), "source/takeaway-2"]) {
    assert.deepEqual(
      preview.nominations.filter((nomination) => nomination.from === from),
      ["best", "tie-a", "tie-b"].map((to, i) => ({
        from,
        to: ref(to),
        similarity: [1, 0.6, 0.6][i],
      })),
    );
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("judges reciprocally nominated pairs once, with scoped evidence and no guessed edge direction", async (t) => {
  const sessions = ["c", "b", "a", "d"].map((id) => session(id, ["02"]));
  const endpoints = new Map(
    sessions.map(({ sessionId, reviewed }) => {
      const evidence = [...reviewed.blocks];
      reviewed.blocks.push({ id: "uncited", role: "user", text: "not cited" });
      return [
        ref(sessionId),
        { ref: ref(sessionId), text: sessionId, evidence },
      ];
    }),
  );
  const decisions = {
    ab: ["adds_detail", "b_to_a"],
    ac: ["answers_open_question", "a_to_b"],
    ad: ["corrects", "undetermined"],
    bc: ["repeats", "undetermined"],
    bd: ["conflicts_with", "undetermined"],
    cd: ["no_supported_link", "undetermined"],
  };
  const calls = [];
  mockLuna(t, (input) => {
    const { A, B } = input;
    assert.deepEqual(input, {
      A: endpoints.get(A.ref),
      B: endpoints.get(B.ref),
    });
    const key = A.text + B.text;
    calls.push(key);
    const [relation, direction] = decisions[key];
    return { relation, direction };
  });

  const {
    model,
    run: runName,
    nominations,
    checks,
    edges,
  } = await judgeBatchRelationships({ run, sessions });
  assert.equal(runName, "scratch");
  assert.equal(model, "gpt-6-luna");
  assert.equal(nominations.length, 12);
  assert.deepEqual(calls, Object.keys(decisions));
  assert.deepEqual(
    checks.map(({ a, b, relation, direction }) => [a, b, relation, direction]),
    Object.entries(decisions).map(([[a, b], [relation, direction]]) => [
      ref(a),
      ref(b),
      relation,
      direction,
    ]),
  );
  assert.deepEqual(
    edges.map(({ from, to, relation }) => [from, to, relation]),
    [
      [ref("b"), ref("a"), "adds_detail"],
      [ref("a"), ref("c"), "answers_open_question"],
      [ref("b"), ref("c"), "repeats"],
      [ref("b"), ref("d"), "conflicts_with"],
    ],
  );
  assert.equal(edges[0].probabilities.adds_detail, 1);
  assert.equal(checks[0].confidence, 0.8);
  assert.equal(checks[2].from, undefined);
  assert.equal(checks[5].from, undefined);
});

test("a session with no takeaways needs no embeddings or Luna calls", async (t) => {
  const fetch = mockLuna(t, () => assert.fail("Luna must not be called"));
  const empty = session("empty", ["01"]);
  empty.takeaways = [];
  delete empty.embeddings;

  assert.deepEqual(await judgeBatchRelationships({ run, sessions: [empty] }), {
    run: "scratch",
    model: "gpt-6-luna",
    nominations: [],
    checks: [],
    edges: [],
  });
  assert.equal(fetch.mock.callCount(), 0);
});

test("preflights every claim and embedding before calling Luna", async (t) => {
  const fetch = mockLuna(t, () => assert.fail("Luna must not be called"));
  const paired = [session("early", ["01", "02"]), session("late", ["03"])];
  for (const [invalidate, expected] of [
    [(unpaired) => delete unpaired.embeddings, /embedding/i],
    [(unpaired) => unpaired.embeddings.pop(), /embedding/i],
    [
      (unpaired) => {
        unpaired.embeddings[0].embeddingTextHash = hash("old text");
      },
      /embedding|hash/i,
    ],
    [
      (unpaired) => {
        unpaired.reviewed.blocks[0].text = "";
      },
      /Invalid cited turn: overlap\/takeaway-1/,
    ],
  ]) {
    const unpaired = session("overlap", ["01", "03"]);
    invalidate(unpaired);
    await assert.rejects(
      judgeBatchRelationships({ run, sessions: [...paired, unpaired] }),
      expected,
    );
    assert.equal(fetch.mock.callCount(), 0);
  }
});
