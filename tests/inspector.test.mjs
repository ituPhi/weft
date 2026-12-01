import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Connection, Database } from "@ladybugdb/core";
import { ensureSchema } from "../dist/schema.js";
import { startInspector } from "../lib/inspector.mjs";

async function seed(path) {
  const db = new Database(path);
  const connection = new Connection(db);
  try {
    await ensureSchema(connection);
    const result = await connection.query(`
      CREATE (s:Session {id:'source', startedAt:'2026-01-01', passage:'Session summary'}),
             (t:Takeaway {id:'idea', text:'First takeaway'}),
             (n:Takeaway {id:'related', text:'Related takeaway'}),
             (e:Entry {id:'message', sessionId:'source', entryId:'turn', role:'user', text:'<b>Original message</b>'}),
             (s)-[:HAS_TAKEAWAY]->(t), (t)-[:CITES]->(e), (t)-[:REPEATS]->(n)
    `);
    result.close();
  } finally {
    await connection.close();
    await db.close();
  }
}

test("inspector serves local read-only browsing from session to evidence and neighboring takeaways", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-inspector-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "test.lbdb");
  await seed(path);
  const oldPath = process.env.WEFT_DB_PATH;
  process.env.WEFT_DB_PATH = path;
  t.after(() => {
    if (oldPath === undefined) delete process.env.WEFT_DB_PATH;
    else process.env.WEFT_DB_PATH = oldPath;
  });
  const { server, url } = await startInspector(dir);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const api = (route) =>
    fetch(`${url}/api/${route}`, { headers: { "x-weft-inspector": "1" } });
  const get = async (route) => {
    const response = await api(route);
    const data = await response.json();
    assert.equal(response.status, 200, data.error);
    return data;
  };

  const html = await fetch(url);
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("cache-control"), "no-store");
  assert.match(await html.text(), /Weft Inspector/);
  assert.equal((await fetch(`${url}/inspector.js`)).status, 200);
  assert.equal((await fetch(`${url}/api/sessions`)).status, 403);
  assert.equal(
    (await fetch(`${url}/api/sessions`, { method: "POST" })).status,
    405,
  );

  assert.equal((await get("sessions")).items[0].preview, "Session summary");
  assert.deepEqual(await get("sessions?offset=1"), { items: [], more: false });
  assert.equal((await get("session?id=source")).takeaways.items[0].id, "idea");
  const idea = await get("takeaway?id=idea");
  assert.equal(idea.sessionId, "source");
  assert.equal(idea.citations.items[0].text, "<b>Original message</b>");
  assert.deepEqual(idea.outgoing.items, [
    { relation: "REPEATS", id: "related", preview: "Related takeaway" },
  ]);
  assert.equal((await get("takeaway?id=related")).incoming.items[0].id, "idea");
  assert.equal((await api("session?id=missing")).status, 404);
  assert.equal((await api("session?id=source%27%20OR%20true")).status, 404);
});
