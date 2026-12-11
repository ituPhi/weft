import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
  createOpenAIDecider,
  replayDecisions,
} from "../lib/decision-replay.mjs";
import "./fixtures/isolated-model-config.mjs";

const exec = promisify(execFile);
const cli = new URL("../scripts/replay-memory-decisions.mjs", import.meta.url);
const skip = { candidates: [], opened: [], closed: [] };
const version = { model: "fake", promptVersion: "1" };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "weft-decisions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const review = join(dir, "review.json");
  await writeFile(
    review,
    JSON.stringify({
      version: 1,
      sessionId: "s",
      project: "/example",
      leafId: "b",
      turns: ["a", "b"].map((id) => ({
        id,
        entries: [{ id, role: "user", text: `Turn ${id}` }],
      })),
    }),
  );
  return { dir, review, run: join(dir, "run") };
}

test("checkpoints each turn before advancing and resumes the saved prefix", async (t) => {
  const { review, run } = await fixture(t);
  const checkpoint = join(run, "turn-000001.json");
  const calls = [];
  async function decide({ currentTurn }) {
    calls.push(currentTurn.id);
    if (currentTurn.id === "a")
      return {
        ...skip,
        opened: [{ text: "Did it pass?", evidence: ["a"] }],
      };
    await readFile(checkpoint);
    throw new Error("interrupted model");
  }
  await assert.rejects(
    replayDecisions(review, run, { ...version, decide }),
    /interrupted model/,
  );
  assert.deepEqual(calls, ["a", "b"]);
  const saved = await readFile(checkpoint, "utf8");
  assert.equal(JSON.parse(saved).turnId, "a");
  await assert.rejects(readFile(join(run, "turn-000002.json")), {
    code: "ENOENT",
  });

  let resumedCalls = 0;
  const outcomes = await replayDecisions(review, run, {
    ...version,
    decide({ currentTurn, outstandingQuestions }) {
      resumedCalls++;
      assert.equal(currentTurn.id, "b");
      assert.equal(outstandingQuestions[0].text, "Did it pass?");
      const closed = outstandingQuestions.map(({ id }) => id);
      return { ...skip, closed };
    },
  });
  assert.equal(resumedCalls, 1);
  assert.deepEqual(outcomes[1].closed, [outcomes[0].opened[0].id]);
  assert.equal(await readFile(checkpoint, "utf8"), saved);
  assert.deepEqual(
    await replayDecisions(review, run, {
      ...version,
      decide: () => assert.fail("completed run must not call model"),
    }),
    outcomes,
  );
});

test("rejects a changed review or model/prompt version before a decision", async (t) => {
  const { review, run } = await fixture(t);
  await replayDecisions(review, run, { ...version, decide: () => skip });
  const decide = () =>
    assert.fail("binding must be checked before calling model");
  for (const changed of [{ model: "other" }, { promptVersion: "2" }]) {
    await assert.rejects(
      replayDecisions(review, run, { ...version, ...changed, decide }),
      /binding differs/,
    );
  }
  await writeFile(review, `${await readFile(review, "utf8")}\n`);
  await assert.rejects(
    replayDecisions(review, run, { ...version, decide }),
    /binding differs/,
  );
});

test("rejects a concurrent writer", async (t) => {
  const { review, run } = await fixture(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const active = replayDecisions(review, run, {
    ...version,
    async decide() {
      started.resolve();
      await release.promise;
      return skip;
    },
  });
  try {
    await Promise.race([active, started.promise]);
    await assert.rejects(
      replayDecisions(review, run, {
        ...version,
        decide: () => assert.fail("locked run must not call model"),
      }),
      /Run is locked/,
    );
  } finally {
    release.resolve();
    await active;
  }
});

test("CLI requires explicit approval and does not accept raw sessions for run", async (t) => {
  const { dir, review, run } = await fixture(t);
  const raw = join(dir, "session.jsonl");
  await writeFile(
    raw,
    JSON.stringify({ type: "session", version: 3, id: "s", cwd: "/example" }),
  );
  const script = cli.pathname;
  await assert.rejects(
    exec(process.execPath, [script, "run", review, run]),
    /Usage:/,
  );
  await assert.rejects(
    exec(process.execPath, [script, "run", raw, run, "--approve"]),
    /prepared decision review/,
  );
  await assert.rejects(readFile(join(run, "run.json")), { code: "ENOENT" });
  const prepared = join(dir, "prepared.json");
  await exec(process.execPath, [script, "prepare", raw, prepared]);
  const saved = await readFile(prepared, "utf8");
  await assert.rejects(
    exec(process.execPath, [script, "prepare", raw, prepared]),
    /EEXIST/,
  );
  assert.equal(await readFile(prepared, "utf8"), saved);
});

const choice = (name, value) => ({ name, type: "choice", choice: value });
const reply = (answers) => ({ ok: true, json: async () => ({ answers }) });

test("Decisions adapter routes intact reviewed messages and prior questions in one batch", async () => {
  const context = {
    currentTurn: {
      entries: [
        {
          id: "ask",
          role: "user",
          text: "Did it pass?\n\n  Keep this line intact.  ",
        },
        { id: "ask", role: "user", text: "Can we get a clone trace?" },
        { id: "call", role: "assistant", call: "call-1" },
        {
          id: "result",
          role: "toolResult",
          call: "call-1",
          status: "returned",
          truncated: true,
          text: "Worktree read: passed. Clone isolation: failed.\nExit code: 1",
        },
        { id: "report", role: "assistant", text: "Everything passed." },
      ],
    },
    previousTurns: [],
    outstandingQuestions: [{ id: "q:old:1", text: "What was the exit code?" }],
  };
  let calls = 0;
  const decide = createOpenAIDecider("fake-key", async (url, options) => {
    calls++;
    assert.equal(url, "https://api.openai.com/v1/decisions");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.authorization, "Bearer fake-key");
    const { model, input, questions } = JSON.parse(options.body);
    assert.equal(model, "gpt-6-luna");
    const { targets, ...review } = JSON.parse(input);
    assert.deepEqual(review, context);
    assert.deepEqual(Object.values(targets), [
      { entryIndexes: [0, 1] },
      { entryIndexes: [3] },
      { entryIndexes: [4] },
    ]);
    assert.equal(questions.length, 4);
    assert.ok(questions.every(({ type }) => type === "choice"));
    assert.match(questions[0].instructions, /never assign unlabeled/);
    assert.match(questions[3].instructions, /outstandingQuestions\[0\]/);
    assert.deepEqual(
      questions[2].choices.map(({ value }) => value),
      ["propose", "skip"],
    );
    return reply([
      choice("closure_0", "close"),
      choice("message_1", "propose"),
      choice("message_0", "wait"),
      { ...choice("message_2", "skip"), text: "Model-authored conclusion" },
    ]);
  });
  assert.deepEqual(await decide(context), {
    candidates: [
      {
        text: "Worktree read: passed. Clone isolation: failed.\nExit code: 1",
        evidence: ["result"],
      },
    ],
    opened: [
      {
        text: "Did it pass?\n\n  Keep this line intact.  \nCan we get a clone trace?",
        evidence: ["ask"],
      },
    ],
    closed: ["q:old:1"],
  });
  assert.equal(calls, 1);
});

test("Decisions adapter rejects missing, duplicate, unexpected and invalid answers", async () => {
  const context = {
    currentTurn: {
      entries: [
        { id: "first", role: "user", text: "First." },
        { id: "second", role: "assistant", text: "Second." },
      ],
    },
    outstandingQuestions: [],
  };
  const first = choice("message_0", "skip");
  for (const answers of [
    undefined,
    [first],
    [first, first],
    [first, choice("unknown", "skip")],
    [first, choice("message_1", "wait")],
    [first, { name: "message_1", type: "text", text: "skip" }],
  ]) {
    const decide = createOpenAIDecider("fake-key", async () => reply(answers));
    await assert.rejects(
      decide(context),
      /one valid decision answer per question/,
    );
  }
});

test("context-dependent proposal cites only the selected earlier message and reply", async () => {
  const context = {
    previousTurns: [
      {
        entries: [{ id: "other", role: "assistant", text: "Use JSON?" }],
      },
      {
        entries: [
          {
            id: "ask",
            role: "assistant",
            text: "Share one database?\nAcross worktrees.",
          },
          { id: "ask", role: "assistant", call: "call-1" },
          { id: "ask", role: "assistant", text: "Keep scratch data separate." },
          { id: "partial", role: "assistant", text: "Another option?" },
          {
            id: "partial",
            role: "assistant",
            text: "Instead use",
            truncated: true,
          },
        ],
      },
    ],
    currentTurn: {
      entries: [
        { id: "answer", role: "user", text: "Yes.\nThat works." },
        { id: "answer", role: "user", text: "Use the shared database." },
      ],
    },
    outstandingQuestions: [],
  };
  let label = "pair_1";
  const decide = createOpenAIDecider("fake", async (_, options) => {
    const { questions } = JSON.parse(options.body);
    assert.match(
      questions[0].choices.find((c) => c.value === "pair_1").description,
      /ask/,
    );
    assert.equal(questions.length, 1);
    assert.deepEqual(
      questions[0].choices.map(({ value }) => value),
      ["propose", "wait", "skip", "pair_0", "pair_1"],
    );
    return reply([choice("message_0", label)]);
  });
  assert.deepEqual((await decide(context)).candidates, [
    {
      text: "Share one database?\nAcross worktrees.\nKeep scratch data separate.\nYes.\nThat works.\nUse the shared database.",
      evidence: ["ask", "answer"],
    },
  ]);
  label = "skip";
  assert.deepEqual(await decide(context), skip);
  label = "pair_2";
  await assert.rejects(decide(context), /valid decision answer/);
});

test("Decisions adapter chunks larger turns without dropping messages", async () => {
  const entries = Array.from({ length: 17 }, (_, i) => ({
    id: `entry-${i}`,
    role: "user",
    text: `Finding ${i}`,
  }));
  const batches = [];
  const decide = createOpenAIDecider("fake-key", async (_url, options) => {
    const { questions } = JSON.parse(options.body);
    batches.push(questions.length);
    return reply(questions.map(({ name }) => choice(name, "propose")));
  });
  const outcome = await decide({
    currentTurn: { entries },
    outstandingQuestions: [],
  });
  assert.deepEqual(batches, [8, 8, 1]);
  assert.deepEqual(
    outcome.candidates,
    entries.map(({ id, text }) => ({ text, evidence: [id] })),
  );
});

test("Decisions adapter needs no request when the current turn has no text", async () => {
  const decide = createOpenAIDecider(undefined, () =>
    assert.fail("no eligible text"),
  );
  assert.deepEqual(
    await decide({
      currentTurn: {
        entries: [{ id: "call", role: "assistant", tool: "bash" }],
      },
      outstandingQuestions: [{ id: "q:old:1", text: "Did it pass?" }],
    }),
    skip,
  );
});
