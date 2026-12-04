import assert from "node:assert/strict";
import test from "node:test";
import { fetchDecision } from "../lib/fetch-decision.mjs";
for (const [name, sequence, expectedDelays] of [
  ["recovers", [503, 503, 200], [1000, 2000]],
  ["stops after second retry", [503, 503, 503], [1000, 2000]],
  ["does not retry 429", [429], []],
  ["does not retry 500", [500], []],
  ["stops on a different error", [503, 401], [1000]],
]) {
  test(name, async () => {
    const delays = [],
      calls = [];
    const result = await fetchDecision(
      { body: "same packet" },
      {
        send: async (_url, opts) => {
          calls.push(opts);
          return new Response(null, { status: sequence[calls.length - 1] });
        },
        wait: async (ms) => {
          delays.push(ms);
        },
      },
    );
    assert.equal(result.status, sequence.at(-1));
    assert.equal(calls.length, sequence.length);
    assert.deepEqual(delays, expectedDelays);
    assert.ok(calls.every((c) => c.body === "same packet"));
  });
}
test("transport failures propagate without retry", async () => {
  let calls = 0;
  await assert.rejects(
    fetchDecision(
      {},
      {
        send: async () => {
          calls++;
          throw Error("offline");
        },
      },
    ),
    /offline/,
  );
  assert.equal(calls, 1);
});
