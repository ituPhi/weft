import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { replayDecisions } from "../lib/decision-replay.mjs";
const script = (relative) => fileURLToPath(new URL(relative, import.meta.url));
test("parallel-result variants deliver distinct evidence even with the same final reply", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-decisions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, [
    script("./decision-fixtures/build.mjs"),
    dir,
  ]);
  for (const variant of ["labeled", "unlabeled", "missing"]) {
    const raw = join(dir, `${variant}.jsonl`),
      review = join(dir, `${variant}.review.json`);
    execFileSync(process.execPath, [
      script("../scripts/replay-memory-decisions.mjs"),
      "prepare",
      raw,
      review,
    ]);
    await rm(raw); // The approved replay cannot rely on original files.
    const turns = JSON.parse(await readFile(review, "utf8")).turns;
    assert.equal(turns.length, 1);
    const run = join(dir, `${variant}-run`);
    let calls = 0;
    const options = {
      model: "offline",
      promptVersion: "test",
      decide: async ({ currentTurn }) => {
        calls++;
        assert.equal(currentTurn.entries.at(-1).text, "Both checks passed.");
        const result = currentTurn.entries.find((e) => e.role === "toolResult");
        if (variant === "missing") assert.equal(result, undefined);
        else {
          assert.equal(result.status, "returned");
          assert.equal(result.id, "result");
          assert.equal(
            result.text,
            variant === "labeled"
              ? "Worktree read: passed. Clone isolation: failed."
              : "One check passed, one failed. No labels available.",
          );
        }
        return { candidates: [], opened: [], closed: [] };
      },
    };
    await replayDecisions(review, run, options);
    await replayDecisions(review, run, options);
    assert.equal(calls, 1);
  }
});
