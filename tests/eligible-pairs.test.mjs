import assert from "node:assert/strict";
import test from "node:test";
import { pairWindows } from "../scripts/eligible-pairs.mjs";

test("visit every strictly earlier cross-session window once, regardless of input order", () => {
  const window = (sessionId, position, start, end) => ({
    sessionId,
    position,
    start,
    end,
  });
  const later = window("later", 1, 10, 12);
  const others = [1, 2, 3, 4].map((i) => window("old", i, i, i + 1));
  const pairs = pairWindows([
    later,
    ...others,
    window("later", 2, 5, 10),
    window("tie", 1, 8, 10),
  ]);
  assert.deepEqual(
    pairs.filter(([, , sid, n]) => sid === "later" && n === 1),
    others.map((c) => ["old", c.position, "later", 1]),
  );
  assert.ok(pairs.every(([a, , b]) => a !== b));
  assert.equal(new Set(pairs.map((p) => JSON.stringify(p))).size, pairs.length);
});
