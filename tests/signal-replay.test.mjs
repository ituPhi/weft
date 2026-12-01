import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { replayDecisions } from "../lib/decision-replay.mjs";
import { replaySignals } from "../lib/signal-replay.mjs";

const exec = promisify(execFile);
const cli = new URL("../scripts/replay-memory-decisions.mjs", import.meta.url);
const empty = { standalone: [], comparisons: [], edges: [] };
const neverClassify = () => assert.fail("classifier must not run");

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "weft-signals-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const review = join(dir, "review.json");
  const turns = ["a", "b", "c", "d"].map((id) => ({
    id,
    entries: [
      { id, role: "user", text: `Turn ${id}` },
      { id, role: "user", text: "Another block in the same source" },
    ],
  }));
  await writeFile(
    review,
    JSON.stringify({
      version: 1,
      sessionId: "s",
      project: "/example",
      leafId: "d",
      turns,
    }),
  );
  return { dir, review, turns, run: join(dir, "run") };
}

test("signals CLI requires explicit approval and a prepared review", async (t) => {
  const { dir, review, run } = await fixture(t);
  const raw = join(dir, "session.jsonl");
  await writeFile(
    raw,
    JSON.stringify({ type: "session", version: 3, id: "s" }),
  );
  await assert.rejects(
    exec(process.execPath, [cli.pathname, "signals", review, run]),
    /Usage:/,
  );
  await assert.rejects(
    exec(process.execPath, [cli.pathname, "signals", raw, run, "--approve"]),
    /prepared decision review/,
  );
  await assert.rejects(readFile(join(run, "run.json")), { code: "ENOENT" });

  // No text sources means the real classifier can run without a network request.
  const prepared = JSON.parse(await readFile(review, "utf8"));
  for (const turn of prepared.turns) {
    turn.entries = [{ id: turn.id, role: "assistant", tool: "bash" }];
  }
  await writeFile(review, JSON.stringify(prepared));
  const { stdout } = await exec(process.execPath, [
    cli.pathname,
    "signals",
    review,
    run,
    "--approve",
  ]);
  assert.match(stdout, /4 turn outcomes/);
  const saved = JSON.parse(
    await readFile(join(run, "turn-000001.json"), "utf8"),
  );
  assert.deepEqual(saved, {
    sessionId: "s",
    turnId: "a",
    entryIds: ["a"],
    ...empty,
  });
});

test("signals stores negative observations intact and resumes with only two preceding turns", async (t) => {
  const { review, turns, run } = await fixture(t);
  const checkpoint = join(run, "turn-000003.json");
  const options = { apiKey: "fake", request: neverClassify };
  const negativeSignals = {
    standalone: [
      {
        entryId: "c",
        signals: {
          decision: {
            choice: "no",
            probabilities: [
              { value: "no", probability: 0.9 },
              { value: "yes", probability: 0.1 },
            ],
          },
        },
      },
    ],
    comparisons: [
      {
        from: "c",
        to: "b",
        relation: {
          choice: "no_supported_relation",
          probabilities: [{ value: "no_supported_relation", probability: 1 }],
        },
        signals: null,
      },
    ],
    edges: [],
  };
  const calls = [];
  await assert.rejects(
    replaySignals(review, run, {
      ...options,
      async classify(context, receivedOptions) {
        const index = calls.length;
        calls.push(context.currentTurn.id);
        assert.deepEqual(context, {
          currentTurn: turns[index],
          previousTurns: turns.slice(Math.max(0, index - 2), index),
        });
        assert.deepEqual(receivedOptions, options);
        if (index === 2) return negativeSignals;
        if (index === 3) {
          await readFile(checkpoint);
          throw new Error("interrupted fake classifier");
        }
        return empty;
      },
    }),
    /interrupted fake classifier/,
  );
  assert.deepEqual(calls, ["a", "b", "c", "d"]);
  await assert.rejects(readFile(join(run, "turn-000004.json")), {
    code: "ENOENT",
  });
  const saved = await readFile(checkpoint, "utf8");
  const record = {
    sessionId: "s",
    turnId: "c",
    entryIds: ["c"],
    ...negativeSignals,
  };
  assert.deepEqual(JSON.parse(saved), record);

  const outcomes = await replaySignals(review, run, {
    classify(context) {
      assert.deepEqual(context, {
        currentTurn: turns[3],
        previousTurns: turns.slice(1, 3),
      });
      return empty;
    },
  });
  assert.deepEqual(outcomes[2], record);
  assert.deepEqual(outcomes[3], {
    sessionId: "s",
    turnId: "d",
    entryIds: ["d"],
    ...empty,
  });
  assert.equal(await readFile(checkpoint, "utf8"), saved);
  assert.deepEqual(
    await replaySignals(review, run, { classify: neverClassify }),
    outcomes,
  );
});

test("signals rejects ambiguous review identities before creating a run", async (t) => {
  const { review, run } = await fixture(t);
  const bytes = await readFile(review, "utf8");
  for (const duplicateTurnId of [true, false]) {
    const malformed = JSON.parse(bytes);
    const [first, second] = malformed.turns;
    if (duplicateTurnId) second.id = first.id;
    else second.entries[0].id = first.entries[0].id;
    await writeFile(review, JSON.stringify(malformed));
    await assert.rejects(
      replaySignals(review, run, { classify: neverClassify }),
      /duplicate turn IDs or source IDs shared by different turns/,
    );
    await assert.rejects(stat(run), { code: "ENOENT" });
  }
});

test("signals rejects wrong mode, changed review bytes, and mismatched checkpoint identities", async (t) => {
  const { review, run } = await fixture(t);
  await replaySignals(review, run, { classify: () => empty });
  await assert.rejects(
    replayDecisions(review, run, {
      model: "fake",
      promptVersion: "1",
      decide: neverClassify,
    }),
    /binding differs/,
  );
  const bytes = await readFile(review, "utf8");
  await writeFile(review, `${bytes}\n`);
  await assert.rejects(
    replaySignals(review, run, { classify: neverClassify }),
    /binding differs/,
  );
  await writeFile(review, bytes);

  const checkpoint = join(run, "turn-000001.json");
  const record = JSON.parse(await readFile(checkpoint));
  for (const changed of [
    { sessionId: "other-session" },
    { turnId: "b" },
    { entryIds: ["b"] },
  ]) {
    await writeFile(checkpoint, JSON.stringify({ ...record, ...changed }));
    await assert.rejects(
      replaySignals(review, run, { classify: neverClassify }),
      /Invalid saved outcome: turn-000001/,
    );
  }
});
