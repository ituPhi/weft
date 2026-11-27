import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Connection, Database } from "@ladybugdb/core";
import { ensureSchema } from "../dist/schema.js";
import register from "../extensions/weft-mem.ts";

test("evidenceFor enforces scope, bounds excerpts and rejects mixed modes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-evidence-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "test.lbdb");
  const db = new Database(path);
  const c = new Connection(db);
  try {
    await ensureSchema(c);
    for (const id of ["wanted", "foreign", "unselected"]) {
      const project = id === "foreign" ? "/other" : "/test";
      const result = await c.query(
        `CREATE (s:Session {id:'${id}', project:'${project}'}), (t:Takeaway {id:'${id}'}), (e:Entry {id:'${id}', sessionId:'${id}', entryId:'turn',role:'user',text:'${"x".repeat(1300)}'}), (s)-[:HAS_TAKEAWAY]->(t), (t)-[:CITES]->(e)`,
      );
      result.close();
    }
  } finally {
    await c.close();
    await db.close();
  }
  for (const [name, value] of Object.entries({
    WEFT_DB_PATH: path,
    WEFT_PROJECT: "/test",
    WEFT_SEMANTIC_SEARCH: "0",
  })) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    });
  }
  let tool;
  register({
    on() {},
    registerTool(v) {
      tool = v;
    },
  });
  const call = (args) =>
    tool.execute("test", args, undefined, undefined, { cwd: "/other" });
  const result = await call({
    evidenceFor: ["wanted", "foreign", "unknown' OR true"],
  });
  assert.deepEqual(result.details, {
    truncated: false,
    rows: [
      {
        takeawayId: "wanted",
        sessionId: "wanted",
        entryId: "turn",
        role: "user",
        excerpt: "x".repeat(1200),
        excerptTruncated: true,
      },
    ],
  });
  for (const evidenceFor of [[], [" "], Array(6).fill("wanted")])
    await assert.rejects(call({ evidenceFor }), /one to five/);
  await assert.rejects(
    call({ query: "hello", evidenceFor: ["wanted"] }),
    /one mode/,
  );
});
