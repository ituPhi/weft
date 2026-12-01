import assert from "node:assert/strict";
import test from "node:test";
import { processDecisionTurn } from "../lib/memory-decision.mjs";

const skip = { candidates: [], opened: [], closed: [] };
const finding = (text, ...evidence) => ({ text, evidence });
const makeReview = () => ({
  version: 1,
  sessionId: "session",
  project: "/project",
  leafId: "entry-5",
  turns: Array.from({ length: 6 }, (_, n) => ({
    id: `turn-${n}`,
    entries: [{ id: `entry-${n}`, role: "assistant", text: `Reply ${n}` }],
  })),
});

async function replay(review, decisions) {
  const prior = [];
  for (const decide of decisions) {
    prior.push(await processDecisionTurn(review, prior.length, prior, decide));
  }
  return prior;
}

test("one turn can produce multiple candidates and questions with stable IDs", async () => {
  const review = makeReview();
  const candidates = [
    finding("First claim", "entry-0"),
    finding("Second claim", "entry-0"),
  ];
  const opened = [
    finding("First question?", "entry-0"),
    finding("Second question?", "entry-0"),
  ];
  const decide = async ({
    currentTurn,
    previousTurns,
    outstandingQuestions,
  }) => {
    assert.deepEqual(currentTurn, review.turns[0]);
    assert.deepEqual(previousTurns, []);
    assert.deepEqual(outstandingQuestions, []);
    return { ...skip, candidates, opened };
  };
  const expected = {
    turnId: "turn-0",
    candidates,
    opened: opened.map((question, n) => ({
      ...question,
      id: `q:turn-0:${n + 1}`,
    })),
    closed: [],
  };
  assert.deepEqual(await processDecisionTurn(review, 0, [], decide), expected);
  assert.deepEqual(await processDecisionTurn(review, 0, [], decide), expected);
});

test("skip preserves open questions and later turns can cite old excerpts and close one", async () => {
  const review = makeReview();
  const [source] = review.turns[0].entries;
  const assistantText = `${"x".repeat(4000)} reviewed reply tail`;
  const user = {
    id: "user-0",
    role: "user",
    text: `${"y".repeat(4000)} reviewed request tail`,
    truncated: false,
  };
  source.text = assistantText;
  source.truncated = true;
  source.private = "not part of the review schema";
  review.turns[0].entries.push({
    id: source.id,
    role: "assistant",
    tool: "read",
    call: "call-1",
  });
  review.turns[0].entries.unshift(user);
  const reviewedTurn = {
    id: "turn-0",
    entries: [
      user,
      {
        id: "entry-0",
        role: "assistant",
        text: assistantText,
        truncated: true,
      },
      { id: "entry-0", role: "assistant", tool: "read", call: "call-1" },
    ],
  };
  const prior = await replay(review, [
    ({ currentTurn }) => {
      assert.deepEqual(currentTurn, reviewedTurn);
      return {
        ...skip,
        opened: [
          finding("Resolved later?", "user-0", "entry-0"),
          finding("Still open?", "entry-0"),
        ],
      };
    },
    ({ previousTurns }) => {
      assert.deepEqual(previousTurns, [reviewedTurn]);
      return skip;
    },
    () => skip,
    ({ currentTurn, previousTurns, outstandingQuestions }) => {
      assert.equal(currentTurn.id, "turn-3");
      assert.deepEqual(
        previousTurns.map(({ id }) => id),
        ["turn-1", "turn-2"],
      );
      assert.equal(outstandingQuestions.length, 2);
      assert.deepEqual(outstandingQuestions[0].excerpts, reviewedTurn.entries);
      return {
        ...skip,
        candidates: [finding("Answer with old context", "entry-0", "entry-3")],
        closed: [outstandingQuestions[0].id],
      };
    },
    ({ outstandingQuestions }) => {
      assert.deepEqual(
        outstandingQuestions.map(({ id }) => id),
        ["q:turn-0:2"],
      );
      return skip;
    },
  ]);
  assert.deepEqual(prior[1], { turnId: "turn-1", ...skip });
  assert.deepEqual(prior[3].closed, ["q:turn-0:1"]);
  await assert.rejects(
    processDecisionTurn(review, 5, prior, () => ({
      ...skip,
      closed: ["q:turn-0:1"],
    })),
    /outstanding question IDs/,
  );
});

test("rejects out-of-context citations, stale candidates, and invalid closes", async () => {
  const review = makeReview();
  const prior = await replay(review, [() => skip, () => skip, () => skip]);
  for (const [result, error] of [
    [
      {
        ...skip,
        candidates: [finding("Invented evidence", "entry-3", "fake")],
      },
      /visible entry IDs/,
    ],
    [
      {
        ...skip,
        candidates: [finding("Future evidence", "entry-3", "entry-4")],
      },
      /visible entry IDs/,
    ],
    [
      { ...skip, opened: [finding("Outside the window?", "entry-0")] },
      /visible entry IDs/,
    ],
    [
      { ...skip, candidates: [finding("Stale claim", "entry-1")] },
      /current turn/,
    ],
    [{ ...skip, candidates: [finding("No evidence")] }, /nonempty evidence/],
    [{ ...skip, closed: ["fake"] }, /outstanding question IDs/],
    [
      {
        ...skip,
        opened: [finding("New question?", "entry-3")],
        closed: ["q:turn-3:1"],
      },
      /outstanding question IDs/,
    ],
    [{ candidates: [] }, /candidates, opened, and closed arrays/],
  ]) {
    await assert.rejects(
      processDecisionTurn(review, 3, prior, () => result),
      error,
    );
  }
});

test("rejects invalid reviews and incomplete or invalid prior records before calling the model", async () => {
  const review = makeReview();
  const noCall = () => assert.fail("decision callback must not run");
  await assert.rejects(
    processDecisionTurn(review, -1, [], noCall),
    /out of range/,
  );
  await assert.rejects(
    processDecisionTurn(review, 1, [], noCall),
    /strict turn prefix/,
  );
  await assert.rejects(
    processDecisionTurn(review, 1, [{ turnId: "turn-2", ...skip }], noCall),
    /reviewed turn order/,
  );
  await assert.rejects(
    processDecisionTurn(
      review,
      1,
      [
        {
          turnId: "turn-0",
          ...skip,
          opened: [{ id: "fake", ...finding("Question?", "entry-0") }],
        },
      ],
      noCall,
    ),
    /expected question ID/,
  );
  review.turns[1].entries[0].id = "entry-0";
  await assert.rejects(
    processDecisionTurn(review, 0, [], noCall),
    /duplicate entry/,
  );
});
