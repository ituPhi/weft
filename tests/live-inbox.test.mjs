import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  watch,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import weftMem from "../extensions/weft-mem.ts";
import { enqueueLiveTurn } from "../lib/live-inbox.mjs";

async function fixture(t, { repo = true } = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "weft-live-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cwd = join(dir, "checkout");
  await mkdir(cwd);
  if (repo) execFileSync("git", ["init", "-q", cwd]);
  const session = SessionManager.create(cwd, join(dir, "sessions"));
  return { session, cwd, inbox: join(cwd, ".git", "weft", "inbox") };
}

function user(session, text) {
  return session.appendMessage({ role: "user", content: text, timestamp: 0 });
}

function assistant(session, text, stopReason = "stop") {
  return session.appendMessage({
    role: "assistant",
    content: [{ type: "text", text }],
    stopReason,
    timestamp: 0,
  });
}

function handlers() {
  const events = new Map();
  weftMem({
    on(name, handler) {
      events.set(name, handler);
    },
    registerTool() {},
  });
  return events;
}

function liveEnvironment(t, overrides = {}) {
  const previous = process.env;
  process.env = {
    ...previous,
    WEFT_CAPTURE: "1",
    WEFT_LIVE_CAPTURE: "1",
    WEFT_DB_PATH: "",
    ...overrides,
  };
  t.after(() => {
    process.env = previous;
  });
}

test("agent_end captures only a fresh completed turn on the active branch", async (t) => {
  liveEnvironment(t);
  t.mock.method(globalThis, "fetch", () => assert.fail("capture called HTTP"));
  const { session, cwd, inbox } = await fixture(t);
  const events = handlers();
  const start = events.get("agent_start");
  const end = events.get("agent_end");
  const ctx = { sessionManager: session, hasUI: false };
  const ctxCwd = t.mock.method(session, "getCwd");

  user(session, "old context");
  assistant(session, "old answer");
  const previousTurns = ["first", "second"].map((text) => {
    const id = user(session, text);
    const reply = `${text} answer`;
    return {
      id,
      entries: [
        { id, role: "user", text },
        { id: assistant(session, reply), role: "assistant", text: reply },
      ],
    };
  });
  const fork = session.getLeafId();
  user(session, "other branch");
  assistant(session, "other branch answer");
  session.branch(fork);

  start({}, ctx);
  end({}, ctx);
  start({}, ctx);
  const current = user(session, "current question");
  const partial = assistant(session, "unfinished", "aborted");
  end({}, ctx);
  assert.equal(ctxCwd.mock.callCount(), 0);
  const ephemeral = { sessionManager: SessionManager.inMemory(cwd) };
  start({}, ephemeral);
  user(ephemeral.sessionManager, "not persisted");
  assistant(ephemeral.sessionManager, "not captured");
  end({}, ephemeral);

  await mkdir(inbox, { recursive: true });
  const changes = watch(inbox, { signal: AbortSignal.timeout(5000) });
  const published = (async () => {
    for await (const { filename } of changes) {
      if (filename?.endsWith(".json")) return filename;
    }
  })();
  start({}, ctx);
  const final = assistant(session, "visit https://private.example/path");
  assert.equal(end({}, ctx), undefined);
  end({}, ctx); // Duplicate event does not schedule another write.
  assert.equal(ctxCwd.mock.callCount(), 1);
  const path = join(inbox, await published);
  const packet = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(packet, {
    version: 1,
    project: join(cwd, ".git"),
    sessionId: session.getSessionId(),
    cwd,
    context: {
      currentTurn: {
        id: current,
        entries: [
          { id: current, role: "user", text: "current question" },
          { id: partial, role: "assistant", text: "unfinished" },
          { id: final, role: "assistant", text: "visit [URL omitted]" },
        ],
      },
      previousTurns,
    },
  });
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("concurrent capture publishes one immutable packet and never falls back to an earlier turn", async (t) => {
  const { session, cwd, inbox } = await fixture(t);
  const turnId = user(session, "question");
  const leafId = assistant(session, "first answer");
  const target = {
    path: session.getSessionFile(),
    leafId,
    turnId,
    sessionId: session.getSessionId(),
    cwd,
  };
  const incomplete = user(session, "new question");
  await enqueueLiveTurn({ ...target, leafId: incomplete, turnId: incomplete });
  await assert.rejects(readdir(inbox), { code: "ENOENT" });

  await Promise.all(Array.from({ length: 4 }, () => enqueueLiveTurn(target)));
  const files = await readdir(inbox);
  assert.equal(files.length, 1);
  assert.match(files[0], /^[a-f0-9]{64}\.json$/);
  const path = join(inbox, files[0]);
  const original = await readFile(path, "utf8");
  session.branch(turnId);
  await enqueueLiveTurn({
    ...target,
    leafId: assistant(session, "new answer"),
  });
  assert.deepEqual(await readdir(inbox), files);
  assert.equal(await readFile(path, "utf8"), original);
});

test("a linked worktree queues in the shared common directory", async (t) => {
  const { cwd, inbox } = await fixture(t);
  execFileSync("git", [
    "-C",
    cwd,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  ]);
  const worktree = join(cwd, "..", "linked");
  execFileSync("git", [
    "-C",
    cwd,
    "worktree",
    "add",
    "-q",
    "--detach",
    worktree,
  ]);
  const session = SessionManager.create(
    worktree,
    join(cwd, "..", "linked-sessions"),
  );
  const turnId = user(session, "question");
  const leafId = assistant(session, "answer");
  await enqueueLiveTurn({
    path: session.getSessionFile(),
    leafId,
    turnId,
    sessionId: session.getSessionId(),
    cwd: worktree,
  });
  const [file] = await readdir(inbox);
  const packet = JSON.parse(await readFile(join(inbox, file), "utf8"));
  assert.equal(packet.project, join(cwd, ".git"));
  assert.equal(packet.cwd, worktree);
});

test("global off and a scratch database disable live capture", (t) => {
  liveEnvironment(t, { WEFT_CAPTURE: "0" });
  assert.equal(handlers().has("agent_end"), false);
  process.env.WEFT_CAPTURE = "1";
  process.env.WEFT_DB_PATH = "/scratch/memory.lbdb";
  assert.equal(handlers().has("agent_end"), false);
});

test("non-repo live capture warns without sending or exposing a path", async (t) => {
  liveEnvironment(t);
  t.mock.method(globalThis, "fetch", () => assert.fail("capture called HTTP"));
  const { session, inbox } = await fixture(t, { repo: false });
  const events = handlers();
  const { promise, resolve } = Promise.withResolvers();
  const ctx = {
    sessionManager: session,
    hasUI: true,
    ui: { notify: (...args) => resolve(args) },
  };
  events.get("agent_start")({}, ctx);
  user(session, "question");
  assistant(session, "answer");
  events.get("agent_end")({}, ctx);
  assert.deepEqual(await promise, [
    "Weft could not queue this turn locally.",
    "warning",
  ]);
  await assert.rejects(readdir(inbox), { code: "ENOENT" });
});
