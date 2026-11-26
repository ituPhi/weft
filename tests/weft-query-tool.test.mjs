import assert from "node:assert/strict";
import test from "node:test";
import register from "../extensions/weft-mem.ts";

test("semantic search shares the existing memory tool and requires explicit opt-in", async (t) => {
  const registered = [];
  register({
    on() {},
    registerTool(tool) {
      registered.push(tool);
    },
  });
  assert.deepEqual(
    registered.map((t) => t.name),
    ["weft_query"],
  );
  const call = (args) =>
    registered[0].execute("test", args, undefined, undefined, {
      cwd: process.cwd(),
    });
  const old = process.env.WEFT_SEMANTIC_SEARCH;
  delete process.env.WEFT_SEMANTIC_SEARCH;
  t.after(() => {
    if (old === undefined) delete process.env.WEFT_SEMANTIC_SEARCH;
    else process.env.WEFT_SEMANTIC_SEARCH = old;
  });
  assert.match((await call({})).content[0].text, /weft-memory/);
  await assert.rejects(
    call({ query: "question", cypher: "MATCH (t) RETURN t" }),
    /not both/,
  );
  await assert.rejects(call({ query: "question" }), /disabled/);
  await assert.rejects(call({ cypher: "CREATE (:Example)" }), /one MATCH/);
});
