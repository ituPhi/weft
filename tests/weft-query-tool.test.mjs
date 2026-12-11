import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import register from "../extensions/weft-mem.ts";
import "./fixtures/isolated-model-config.mjs";

test("Pi reports semantic availability and fails closed without embedding calls", async (t) => {
  const registered = [];
  const handlers = new Map();
  register({
    on(name, handler) {
      handlers.set(name, handler);
    },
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
  for (const key of ["WEFT_SEMANTIC_SEARCH", "OPENAI_API_KEY"]) {
    const old = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Unexpected network call");
  });
  const help = async () => (await call({})).content[0].text;
  assert.match(await help(), /weft-memory/);
  assert.match(await help(), /unavailable without OPENAI_API_KEY.*cypher/i);
  await assert.rejects(call({ query: "question" }), /OPENAI_API_KEY.*cypher/);
  process.env.OPENAI_API_KEY = "mock-key";
  assert.match(await help(), /semantic search is enabled/i);
  const promptGuidelines = [];
  handlers.get("before_agent_start")({
    systemPromptOptions: { promptGuidelines },
  });
  assert.match(promptGuidelines.join("\n"), /semantic search is enabled/i);
  await assert.rejects(
    call({ query: "question", cypher: "MATCH (t) RETURN t" }),
    /one mode/,
  );
  for (const setting of ["0", "invalid", ""]) {
    process.env.WEFT_SEMANTIC_SEARCH = setting;
    assert.match(await help(), /semantic search is disabled/i);
    await assert.rejects(call({ query: "question" }), /disabled/);
  }
  await assert.rejects(call({ cypher: "CREATE (:Example)" }), /one MATCH/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("capture requires repository memory and keeps the original session cwd", async (t) => {
  for (const key of ["WEFT_CAPTURE", "WEFT_DB_PATH", "WEFT_PROJECT"]) {
    const old = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const repo = await realpath(await mkdtemp(join(tmpdir(), "weft-capture-")));
  t.after(() => rm(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);
  const cwd = join(repo, "nested");
  await mkdir(cwd);
  const project = join(repo, ".git");
  const handlers = new Map();
  register({
    on(name, handler) {
      handlers.set(name, handler);
    },
    registerTool() {},
  });
  const posts = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    posts.push(JSON.parse(options.body));
    return { ok: true };
  });
  const entries = [];
  const ctx = {
    sessionManager: {
      getCwd: () => cwd,
      getEntries: () => entries,
      getSessionFile: () => "fixture.jsonl",
      getSessionId: () => "fixture",
    },
  };
  const addMessage = (id) =>
    entries.push({
      type: "message",
      id,
      timestamp: "2026-01-01T00:00:00Z",
      message: { role: "user", content: "Fixture" },
    });
  handlers.get("session_start")({}, ctx);
  addMessage("before-init");
  await handlers.get("agent_end")({}, ctx);
  assert.deepEqual(posts, []);

  // Capture only checks for initialization; the HTTP server writes the DB.
  await mkdir(join(project, "weft"));
  await writeFile(join(project, "weft", "memory.lbdb"), "");
  addMessage("after-init");
  await handlers.get("agent_end")({}, ctx);
  assert.deepEqual(posts, [
    {
      sessionId: "fixture",
      entryId: "after-init",
      project,
      cwd,
      repository: true,
      role: "user",
      timestamp: "2026-01-01T00:00:00Z",
      text: "Fixture",
    },
  ]);

  process.env.WEFT_DB_PATH = join(repo, "scratch.lbdb");
  process.env.WEFT_PROJECT = repo;
  addMessage("scratch");
  await handlers.get("agent_end")({}, ctx);
  assert.equal(posts.length, 2);
  assert.equal(posts[1].project, repo);
  assert.equal(posts[1].cwd, cwd);
  assert.equal("repository" in posts[1], false);
});
