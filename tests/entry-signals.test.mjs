import assert from "node:assert/strict";
import test from "node:test";
import { classifyEntrySignals } from "../lib/entry-signals.mjs";
import "./fixtures/isolated-model-config.mjs";

const entry = (id, text = id) => ({ id, role: "assistant", text });
const turn = (id, ...entries) => ({ id, entries });
const tool = {
  id: "result",
  role: "toolResult",
  text: "  Outcome  ",
  status: "error",
  tool: "bash",
  call: "call-1",
  truncated: true,
};
const call = {
  id: "call-only",
  role: "assistant",
  tool: "bash",
  call: "call-1",
};

function fixtureRequest({
  choose = (q) => q.choices[0].value,
  mutate = () => {},
} = {}) {
  const batches = [];
  const request = async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/decisions");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.authorization, "Bearer fake");
    const { model, input, questions } = JSON.parse(options.body);
    assert.equal(model, "gpt-6-luna");
    assert.ok(questions.length > 0 && questions.length <= 8);
    const { sources, targets } = JSON.parse(input);
    assert.deepEqual(
      new Set(sources.map(({ id }) => id)),
      new Set(Object.values(targets).flatMap(Object.values)),
    );
    batches.push({ sources, targets, questions });
    const answers = questions
      .map((q) => ({
        name: q.name,
        type: "choice",
        choice: choose(q, targets[q.name]),
        probabilities: q.choices.map(({ value }) => ({
          value,
          probability: 1 / q.choices.length,
        })),
      }))
      .reverse();
    mutate(answers);
    return { ok: true, json: async () => ({ answers }) };
  };
  return { batches, request };
}

test("groups intact blocks, bounds backward comparisons and batches both passes", async () => {
  const chunk = entry("q0", "  first line\n ");
  const rest = entry("q0", "Second block");
  const metadata = { ...call, id: "q0" };
  const { batches, request } = fixtureRequest({
    choose: (q, { entryId, from, to }) => {
      if (q.choices.length === 5)
        return from === "final" && ["result", "q0"].includes(to)
          ? "clarifies"
          : "no_supported_relation";
      return entryId ? "yes" : "no";
    },
  });
  const result = await classifyEntrySignals(
    {
      previousTurns: [
        turn("old", entry("old")),
        turn("prior-2", entry("a"), entry("b")),
        turn("prior-1", entry("c"), entry("d")),
      ],
      currentTurn: turn(
        "current",
        chunk,
        metadata,
        rest,
        call,
        tool,
        entry("final"),
      ),
    },
    { apiKey: "fake", request },
  );
  assert.deepEqual(
    result.standalone.map(({ entryId }) => entryId),
    ["q0", "result", "final"],
  );
  assert.deepEqual(
    result.comparisons.map(({ from, to }) => [from, to]),
    [
      ["q0", "a"],
      ["q0", "b"],
      ["q0", "c"],
      ["q0", "d"],
      ["result", "b"],
      ["result", "c"],
      ["result", "d"],
      ["result", "q0"],
      ["final", "c"],
      ["final", "d"],
      ["final", "q0"],
      ["final", "result"],
    ],
  );
  assert.deepEqual(
    batches.map(({ questions }) => questions.length),
    [8, 8, 8, 8],
  );
  assert.deepEqual(batches[0].sources, [
    { id: "q0", turnId: "current", blocks: [chunk, metadata, rest] },
    { id: "result", turnId: "current", blocks: [tool] },
  ]);
  assert.equal(batches[0].targets.q0.entryId, "q0");
  assert.ok(
    batches
      .at(-1)
      .questions.every(({ instructions }) =>
        instructions.includes("only what this relationship establishes"),
      ),
  );
  assert.deepEqual(
    result.edges.map(({ type, to, relation }) => [
      type,
      to,
      relation.choice,
      relation.probabilities.length,
    ]),
    [
      ["RELATED_TO", "q0", "clarifies", 5],
      ["RELATED_TO", "result", "clarifies", 5],
    ],
  );
  assert.equal(result.comparisons[0].signals, null);
  assert.equal(result.edges[0].signals.decision.choice, "no");
  assert.deepEqual(Object.keys(result.edges[0].signals), [
    "decision",
    "constraint",
    "observed_result",
    "open_question",
  ]);
  assert.deepEqual(result.standalone[0].signals.decision.probabilities, [
    { value: "yes", probability: 0.5 },
    { value: "no", probability: 0.5 },
  ]);
});

test("a call-only turn sends nothing", async () => {
  const request = () => assert.fail("Unexpected request");
  assert.deepEqual(
    await classifyEntrySignals(
      { currentTurn: turn("current", call) },
      { request },
    ),
    { standalone: [], comparisons: [], edges: [] },
  );
});

for (const [label, mutate] of Object.entries({
  "missing answer": (answers) => answers.pop(),
  "unknown name": ([answer]) => {
    answer.name = "unknown";
  },
  "duplicate name": ([answer, other]) => {
    answer.name = other.name;
  },
  "wrong type": ([answer]) => {
    answer.type = "text";
  },
  "unknown choice": ([answer]) => {
    answer.choice = "maybe";
  },
  "missing option": ([answer]) => answer.probabilities.pop(),
  "wrong option": ([answer]) => {
    answer.probabilities[0].value = "maybe";
  },
  "duplicate option": ([answer]) => {
    answer.probabilities[0].value = answer.probabilities[1].value;
  },
  "invalid probability": ([answer]) => {
    answer.probabilities[0].probability = 1.01;
  },
})) {
  test(`fails closed on ${label}`, async () => {
    const { request } = fixtureRequest({ mutate });
    await assert.rejects(
      classifyEntrySignals(
        { currentTurn: turn("current", entry("text")) },
        { apiKey: "fake", request },
      ),
      /valid choice with complete probabilities/,
    );
  });
}
