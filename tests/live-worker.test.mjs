import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Connection, Database } from "@ladybugdb/core";
import {
  classifyPacket,
  classifierVersion,
  draftFinding,
  parseLiveCommand,
} from "../lib/live-worker.mjs";
import { ensureSchema } from "../src/schema.ts";
import "./fixtures/isolated-model-config.mjs";

const signals = { standalone: [], comparisons: [], edges: [] };

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "weft-worker-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const project = join(cwd, ".git");
  const inbox = join(project, "weft", "inbox");
  await mkdir(inbox, { recursive: true });
  const path = join(inbox, "packet.json");
  const packet = {
    version: 1,
    project,
    sessionId: "session",
    cwd,
    context: { currentTurn: { id: "turn", entries: [] }, previousTurns: [] },
  };
  const save = (data = packet, destination = path) =>
    writeFile(destination, JSON.stringify(data));
  await save();
  return { cwd, project, inbox, path, packet, save };
}

test("approvals are exact, separate, and never implicit", () => {
  for (const args of [
    ["classify", "x"],
    ["draft", "x"],
    ["pending", "--approve"],
    ["draft", "x", "--approve", "y"],
    ["classify", "--approve", "--approve"],
  ]) {
    assert.throws(() => parseLiveCommand(args), /Usage/);
  }
  assert.deepEqual(parseLiveCommand(["pending", "x"]), {
    command: "pending",
    target: "x",
  });
  for (const command of ["classify", "draft"]) {
    assert.deepEqual(parseLiveCommand([command, "x", "--approve"]), {
      command,
      target: "x",
      approved: true,
    });
  }
});

test("classification retries a staged write without another model call and deduplicates a committed empty result", async (t) => {
  const { project, path, packet, inbox, save } = await fixture(t);
  const conn = {};
  let calls = 0;
  let commits = 0;
  const deps = {
    approved: true,
    classify: async (context) => {
      assert.deepEqual(context, packet.context);
      calls++;
      return signals;
    },
    recordSignals: async (database, input) => {
      const { version, ...rest } = packet;
      assert.equal(database, conn);
      assert.deepEqual(input, { ...rest, signals, version: classifierVersion });
      if (++commits === 1) throw new Error("write interrupted");
    },
  };
  await assert.rejects(
    classifyPacket(conn, project, path, deps),
    /interrupted/,
  );
  const modified = structuredClone(packet);
  modified.context.currentTurn.entries.push({
    id: "turn",
    role: "user",
    text: "Edited during the retry window",
  });
  await save(modified);
  await assert.rejects(
    classifyPacket(conn, project, path, deps),
    /staged receipt/,
  );
  await save();
  assert.deepEqual(await classifyPacket(conn, project, path, deps), {
    status: "classified",
    turnId: "turn",
  });
  const copy = join(inbox, "copy.json");
  await save(modified, copy);
  await assert.rejects(
    classifyPacket(conn, project, copy, deps),
    /packet changed/,
  );
  await save(packet, copy);
  assert.deepEqual(await classifyPacket(conn, project, copy, deps), {
    status: "already-classified",
    turnId: "turn",
  });
  assert.equal(calls, 1);
  assert.equal(commits, 2);
});

test("classification rejects wrong-project, malformed, outside and symlink inputs before calling the model", async (t) => {
  const { project, cwd, path, packet, save, inbox } = await fixture(t);
  const deps = {
    approved: true,
    classify: () => assert.fail("unexpected model call"),
  };
  await assert.rejects(
    classifyPacket(null, project, path, { ...deps, approved: false }),
    /--approve/,
  );
  await save({ ...packet, project: join(cwd, "other.git") });
  await assert.rejects(
    classifyPacket(null, project, path, deps),
    /another repository/,
  );
  await save({
    ...packet,
    context: {
      ...packet.context,
      currentTurn: {
        id: "turn",
        entries: [{ id: "turn", role: "system", text: "not reviewed" }],
      },
    },
  });
  await assert.rejects(
    classifyPacket(null, project, path, deps),
    /reviewed entry/,
  );
  const outside = join(cwd, "outside.json");
  await save(packet, outside);
  await assert.rejects(classifyPacket(null, project, outside, deps), /inside/);
  const linked = join(inbox, "linked.json");
  await symlink(outside, linked);
  await assert.rejects(classifyPacket(null, project, linked, deps), {
    code: "ELOOP",
  });
});

test("Luna receives only normalized reviewed blocks", async (t) => {
  const { project, path, packet, save } = await fixture(t);
  packet.raw = "private session";
  packet.context.currentTurn.entries.push({
    id: "turn",
    role: "user",
    text: "Reviewed constraint",
    raw: "private original message",
  });
  await save();
  let requests = 0;
  const result = await classifyPacket(null, project, path, {
    approved: true,
    apiKey: "test-key",
    request: async (url, options) => {
      requests++;
      assert.equal(url, "https://api.openai.com/v1/decisions");
      const body = JSON.parse(options.body);
      assert.equal(body.model, "gpt-6-luna");
      assert.deepEqual(JSON.parse(body.input).sources, [
        {
          id: "turn",
          turnId: "turn",
          blocks: [{ id: "turn", role: "user", text: "Reviewed constraint" }],
        },
      ]);
      assert.ok(!options.body.includes("private"));
      return {
        ok: true,
        json: async () => ({
          answers: body.questions.map(({ name, choices }) => ({
            name,
            type: "choice",
            choice: "no",
            probabilities: choices.map(({ value }) => ({
              value,
              probability: value === "no" ? 1 : 0,
            })),
          })),
        }),
      };
    },
    recordSignals: async (_conn, { signals, version }) => {
      assert.equal(version, classifierVersion);
      assert.equal(signals.standalone[0].signals.constraint.choice, "no");
    },
  });
  assert.equal(result.status, "classified");
  assert.equal(requests, 1);
});

const output = (draft) => ({
  ok: true,
  json: async () => ({
    status: "completed",
    output: [
      { content: [{ type: "output_text", text: JSON.stringify({ draft }) }] },
    ],
  }),
});

test("drafting looks up only the approved ID and sends only reviewed evidence to Sol", async () => {
  const conn = {};
  const project = "/private/project/.git";
  const id = "finding-beyond-preview";
  const evidence = [
    {
      id: "later",
      role: "toolResult",
      text: "Reviewed result",
      blocks: [{ status: "error", truncated: true, raw: "Do not send" }],
    },
    { id: "earlier", role: "user", text: "Reviewed request" },
  ];
  let pending = true;
  let lookups = 0;
  let requests = 0;
  const deps = {
    approved: true,
    apiKey: "test-key",
    pendingPacketById: async (...args) => {
      assert.deepEqual(args, [conn, project, id]);
      lookups++;
      return pending
        ? {
            id,
            project,
            kind: "pair",
            evidence,
            raw: "Do not send",
            judgment: { relation: { choice: "clarifies" } },
          }
        : null;
    },
    request: async (url, options) => {
      requests++;
      assert.equal(url, "https://api.openai.com/v1/responses");
      const body = JSON.parse(options.body);
      assert.equal(body.model, "gpt-6.1-sol");
      assert.equal(body.store, false);
      assert.equal(body.text.format.type, "json_schema");
      assert.deepEqual(JSON.parse(body.input), {
        kind: "pair",
        relation: "clarifies",
        signals: [],
        evidence: [
          {
            id: "later",
            role: "toolResult",
            text: "Reviewed result",
            status: "error",
            truncated: true,
          },
          evidence[1],
        ],
      });
      return output({
        text: "The reviewed result clarified the request.",
        evidence: ["later", "earlier"],
      });
    },
    finishFinding: async (...args) => {
      assert.deepEqual(args, [
        conn,
        project,
        id,
        {
          text: "The reviewed result clarified the request.",
          evidence: ["later", "earlier"],
        },
      ]);
      pending = false;
    },
  };
  await assert.rejects(
    draftFinding(conn, project, id, { ...deps, approved: false }),
    /--approve/,
  );
  assert.equal(lookups, 0);
  assert.equal((await draftFinding(conn, project, id, deps)).status, "drafted");
  assert.equal(
    (await draftFinding(conn, project, id, deps)).status,
    "not-pending",
  );
  assert.equal(lookups, 2);
  assert.equal(requests, 1);
});

test("a structured decline finishes the finding, but invalid evidence and provider refusal leave it pending", async () => {
  let finished = 0;
  const deps = {
    approved: true,
    apiKey: "test-key",
    pendingPacketById: async () => ({
      id: "f",
      project: "p",
      kind: "standalone",
      evidence: [{ id: "e", role: "assistant", text: "Reviewed claim" }],
    }),
    finishFinding: async (_conn, _project, _id, draft) => {
      assert.equal(draft, null);
      finished++;
    },
  };
  await assert.rejects(
    draftFinding(null, "p", "f", {
      ...deps,
      request: async () => output({ text: "Something", evidence: ["outside"] }),
    }),
    /supplied evidence/,
  );
  await assert.rejects(
    draftFinding(null, "p", "f", {
      ...deps,
      request: async () => ({
        ok: true,
        json: async () => ({
          status: "completed",
          output: [{ content: [{ type: "refusal" }] }],
        }),
      }),
    }),
    /remains pending/,
  );
  assert.equal(finished, 0);
  assert.equal(
    (
      await draftFinding(null, "p", "f", {
        ...deps,
        request: async () => output(null),
      })
    ).status,
    "declined",
  );
  assert.equal(finished, 1);
});

test("CLI refuses uninitialized repos and serializes on the LadybugDB file lock", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "weft-worker-cli-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  assert.equal(spawnSync("git", ["init", "-q"], { cwd }).status, 0);
  const project = join(cwd, ".git");
  const directory = join(project, "weft");
  const dbPath = join(directory, "memory.lbdb");
  const script = fileURLToPath(
    new URL("../scripts/live-memory.mjs", import.meta.url),
  );
  const run = (...args) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        OPENAI_API_KEY: "",
        WEFT_DB_PATH: join(cwd, "override.lbdb"),
      },
    });
  assert.match(run("pending").stderr, /No Weft database/);
  await mkdir(directory);
  await writeFile(dbPath, "");
  assert.equal(run("classify", "unused.json", "--approve").status, 1);
  assert.equal((await stat(dbPath)).size, 0);
  await assert.rejects(stat(join(cwd, "override.lbdb")), { code: "ENOENT" });
  await rm(dbPath);
  const db = new Database(dbPath);
  try {
    const conn = new Connection(db);
    try {
      await ensureSchema(conn);
      const blocked = run("draft", "unused", "--approve");
      assert.equal(blocked.status, 1);
      assert.match(blocked.stderr, /lock/i);
    } finally {
      await conn.close();
    }
  } finally {
    await db.close();
  }
  assert.deepEqual(JSON.parse(run("pending").stdout), []);
  assert.equal(run("draft", "not-pending", "--approve").status, 0);
  const inbox = join(directory, "inbox");
  await mkdir(inbox);
  const packetPath = join(inbox, "packet.json");
  await writeFile(
    packetPath,
    JSON.stringify({
      version: 1,
      project,
      sessionId: "s",
      cwd,
      context: { currentTurn: { id: "t", entries: [] }, previousTurns: [] },
    }),
  );
  assert.equal(
    JSON.parse(run("classify", packetPath, "--approve").stdout).status,
    "classified",
  );
  assert.equal(
    JSON.parse(run("classify", packetPath, "--approve").stdout).status,
    "already-classified",
  );
});
