import assert from "node:assert/strict";
import { test } from "node:test";
import {
  judgeSemanticPair,
  judgeTakeawayRelation,
} from "../lib/judge-takeaway-relation.mjs";
import "./fixtures/isolated-model-config.mjs";

const labelNames = [
  "adds_detail",
  "answers_open_question",
  "corrects",
  "supersedes",
  "conflicts_with",
  "repeats",
  "no_supported_link",
];
const A = { text: "First claim", citedTurns: [{ text: "First evidence" }] };
const B = { text: "Second claim", citedTurns: [{ text: "Second evidence" }] };
const probabilities = labelNames.map((value, index) => ({
  value,
  probability: (index + 1) / 28,
}));
const scores = Object.fromEntries(
  probabilities.map(({ value, probability }) => [value, probability]),
);
const relation = (choice) => ({
  name: "relation",
  type: "choice",
  choice,
  probabilities,
  confidence: 0.81,
});
const direction = (choice) => ({ name: "direction", type: "choice", choice });

function mockDecisions(t, answers) {
  const usageLog = process.env.WEFT_USAGE_LOG;
  delete process.env.WEFT_USAGE_LOG;
  t.after(() => {
    if (usageLog !== undefined) process.env.WEFT_USAGE_LOG = usageLog;
  });
  return t.mock.method(globalThis, "fetch", async (url, { body, method }) => {
    assert.equal(url, "https://api.openai.com/v1/decisions");
    assert.equal(method, "POST");
    const request = JSON.parse(body);
    assert.equal(request.model, "gpt-6-luna");
    assert.deepEqual(JSON.parse(request.input), { A, B });
    return Response.json({ answers });
  });
}

for (const [label, orientation] of [
  ["answers_open_question", "a_to_b"],
  ["corrects", "b_to_a"],
  ["corrects", "undetermined"],
  ["repeats", "undetermined"],
  ["no_supported_link", "undetermined"],
]) {
  test(`semantic pair sends both questions once and preserves ${label}/${orientation}`, async (t) => {
    const fetch = mockDecisions(t, [relation(label), direction(orientation)]);
    assert.deepEqual(await judgeSemanticPair(A, B), {
      relation: label,
      direction: orientation,
      probabilities: scores,
      confidence: 0.81,
    });
    assert.equal(fetch.mock.callCount(), 1);
    const { questions } = JSON.parse(fetch.mock.calls[0].arguments[1].body);
    assert.deepEqual(
      questions.map(({ name }) => name),
      ["relation", "direction"],
    );
    assert.deepEqual(
      questions[0].choices.map(({ value }) => value),
      labelNames,
    );
    assert.deepEqual(
      questions[1].choices.map(({ value }) => value),
      ["b_to_a", "a_to_b", "undetermined"],
    );
    assert.match(
      questions[0].instructions,
      /input order conveys no chronology/,
    );
    assert.match(
      questions[0].instructions,
      /do not link based on copied evidence alone/,
    );
    assert.match(questions[1].instructions, /Do not force a direction/);
  });
}

test("semantic pair fails closed on a missing or invalid orientation", async (t) => {
  for (const [answers, error] of [
    [[relation("corrects")], /Missing valid relation decision/],
    [
      [relation("corrects"), direction("left")],
      /Missing valid direction decision/,
    ],
  ]) {
    await t.test(String(error), async (t) => {
      mockDecisions(t, answers);
      await assert.rejects(judgeSemanticPair(A, B), error);
    });
  }
});

test("legacy judge keeps its ordered prompt and direction-free result", async (t) => {
  const fetch = mockDecisions(t, [relation("corrects")]);
  assert.deepEqual(await judgeTakeawayRelation(A, B), {
    relation: "corrects",
    probabilities: scores,
    confidence: 0.81,
  });
  assert.equal(fetch.mock.callCount(), 1);
  const { questions } = JSON.parse(fetch.mock.calls[0].arguments[1].body);
  assert.equal(questions.length, 1);
  assert.equal(questions[0].name, "relation");
  assert.match(
    questions[0].instructions,
    /later takeaway B contribute to earlier takeaway A/,
  );
  assert.deepEqual(
    questions[0].choices.map(({ value }) => value),
    labelNames,
  );
});
