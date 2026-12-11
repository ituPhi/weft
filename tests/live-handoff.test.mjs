import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Connection, Database } from "@ladybugdb/core";
import { classifyPacket, draftFinding } from "../lib/live-worker.mjs";
import {
  recordSignals,
  pendingPackets,
  pendingPacketById,
  finishFinding,
} from "../lib/finding-graph.mjs";
import { enqueueLiveTurn } from "../lib/live-inbox.mjs";
import { requireRepoMemory } from "../lib/repo-memory.mjs";
import "./fixtures/isolated-model-config.mjs";

// Exercise real review, classifier protocol, repository schema and Cypher.
// Only the two providers' judgments are simulated.
test("a reviewed question and reply become one cited draft, not a promoted takeaway", async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "weft-handoff-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL("../scripts/weft.mjs", import.meta.url)), "init"],
    { cwd: repo },
  );
  const { project, dbPath } = await requireRepoMemory(repo);
  const sessionId = "demo";
  const path = join(repo, "demo.jsonl");
  const msg = (id, parentId, role, text) => ({
    id,
    parentId,
    type: "message",
    message: {
      role,
      content: [{ type: "text", text }],
      ...(role === "assistant" ? { stopReason: "stop" } : {}),
    },
  });
  await writeFile(
    path,
    [
      { type: "session", version: 3, id: sessionId, cwd: repo },
      msg("start", null, "user", "Let’s choose the storage layout."),
      msg(
        "question",
        "start",
        "assistant",
        "Should linked worktrees share one database?",
      ),
      msg("answer", "question", "user", "Yes."),
      msg("end", "answer", "assistant", "Understood."),
    ]
      .map((r) => JSON.stringify(r))
      .join("\n"),
  );
  await enqueueLiveTurn({
    path,
    sessionId,
    cwd: repo,
    turnId: "answer",
    leafId: "end",
  });
  const inbox = join(project, "weft", "inbox");
  const [name] = await readdir(inbox);
  const packetPath = join(inbox, name);
  const request = async (_, options) => {
    const { questions, input } = JSON.parse(options.body);
    const { targets } = JSON.parse(input);
    return {
      ok: true,
      json: async () => ({
        answers: questions.map((q) => {
          const { from, to } = targets[q.name];
          const pair = from === "answer" && to === "question";
          const choice =
            q.choices.length > 2
              ? pair
                ? "answers"
                : "no_supported_relation"
              : pair && q.instructions.includes("adopted choice")
                ? "yes"
                : "no";
          return {
            name: q.name,
            type: "choice",
            choice,
            probabilities: q.choices.map((c) => ({
              value: c.value,
              probability: Number(c.value === choice),
            })),
          };
        }),
      }),
    };
  };
  const db = new Database(dbPath);
  const conn = new Connection(db);
  try {
    const classify = () =>
      classifyPacket(conn, project, packetPath, {
        approved: true,
        recordSignals,
        request,
        apiKey: "fake",
      });
    assert.equal((await classify()).status, "classified");
    assert.equal((await classify()).status, "already-classified");
    const [packet, ...rest] = await pendingPackets(conn, project);
    assert.deepEqual(rest, []);
    assert.ok(packet);
    assert.deepEqual(
      new Set(packet.evidence.map((e) => e.id)),
      new Set(["answer", "question"]),
    );
    assert.deepEqual(await pendingPacketById(conn, project, packet.id), packet);
    const draft = {
      text: "The user chose one shared database for linked worktrees.",
      evidence: ["question", "answer"],
    };
    let calls = 0;
    const runDraft = () =>
      draftFinding(conn, project, packet.id, {
        approved: true,
        pendingPacketById,
        finishFinding,
        apiKey: "fake",
        request: async (url, options) => {
          calls++;
          assert.match(url, /responses$/);
          const body = JSON.parse(options.body);
          assert.equal(body.store, false);
          assert.deepEqual(
            JSON.parse(body.input).evidence.map((e) => e.id),
            ["answer", "question"],
          );
          return {
            ok: true,
            json: async () => ({
              status: "completed",
              output: [
                {
                  content: [
                    { type: "output_text", text: JSON.stringify({ draft }) },
                  ],
                },
              ],
            }),
          };
        },
      });
    assert.equal((await runDraft()).status, "drafted");
    await runDraft();
    assert.equal(calls, 1);
    await classify();
    assert.deepEqual(await pendingPackets(conn, project), []);
    for (const [query, expected] of [
      ["MATCH (:Entry)-[r:RELATED_TO]->(:Entry) RETURN count(r) AS n", 1],
      ["MATCH (t:Takeaway) RETURN count(t) AS n", 0],
    ]) {
      const result = await conn.query(query);
      try {
        assert.equal(Number((await result.getAll())[0].n), expected);
      } finally {
        result.close();
      }
    }
  } finally {
    await conn.close();
    await db.close();
  }
});
