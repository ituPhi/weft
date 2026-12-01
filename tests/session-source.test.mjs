import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  loadReviewedBatch,
  loadReviewedSession,
  saveReviewLock,
} from "../lib/session-source.mjs";

const timestamp = "2026-01-01T00:00:00Z";
const message = (id, parentId, role, content, extra) => ({
  type: "message",
  id,
  parentId,
  timestamp,
  message: { role, content, ...extra },
});
const jsonl = (rows) =>
  `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "weft-session-source-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const run = join(cwd, "run");
  await mkdir(run);
  const session = {
    sessionId: "session",
    format: "pi-jsonl-v1",
    path: join(cwd, "session.jsonl"),
    transcript: "review.json",
    through: "result",
  };
  const rows = [
    { type: "session", version: 2, id: "session", cwd, timestamp },
    message("ask", null, "user", "prefix alpha private beta suffix"),
    message("reply", "ask", "assistant", [
      { type: "text", text: "A reply to omit" },
      { type: "toolCall", name: "read", id: "native-call", arguments: {} },
    ]),
    message("result", "reply", "toolResult", "Tool output", {
      toolCallId: "native-call",
      isError: false,
    }),
    message("sibling", "ask", "assistant", "Different branch"),
  ];
  const saveSource = () => writeFile(session.path, jsonl(rows));
  await saveSource();
  const ask = { id: "ask", role: "user", text: "alpha", origin: "new" };
  const call = {
    id: "reply",
    role: "assistant",
    tool: "read",
    call: "call-1",
    origin: "new",
  };
  const result = {
    id: "result",
    role: "toolResult",
    call: "call-1",
    status: "returned",
    origin: "new",
  };
  const saveReview = (blocks) =>
    writeFile(join(cwd, session.transcript), JSON.stringify(blocks));
  const load = (overrides) =>
    loadReviewedSession(cwd, cwd, { ...session, ...overrides });
  const loadBatch = () =>
    loadReviewedBatch(run, { project: cwd, sessions: [session] });
  const pin = async () =>
    saveReviewLock(run, [session], [(await load()).digest]);
  return {
    session,
    rows,
    saveSource,
    ask,
    call,
    result,
    saveReview,
    load,
    loadBatch,
    pin,
  };
}

test("review accepts omitted blocks, verbatim excerpts and redacted spans without restoring text", async (t) => {
  const { ask, call, saveReview, load } = await fixture(t);
  for (const text of ["alpha", "alpha[redacted]beta"]) {
    const blocks = [{ ...ask, text }, call];
    await saveReview(blocks);
    const reviewed = await load();
    assert.deepEqual(reviewed.blocks, blocks);
    assert.deepEqual(reviewed.entries, [
      { id: "ask", timestamp, role: "user" },
      { id: "reply", timestamp, role: "assistant" },
    ]);
  }
});

test("review rejects extra fields, changed metadata or text, and blocks outside source order or branch", async (t) => {
  const { ask, call, result, saveReview, load } = await fixture(t);
  const cases = [
    ["extra field", [{ ...call, arguments: {} }], "reply"],
    ["changed role", [{ ...ask, role: "assistant" }], "ask"],
    ["changed origin", [{ ...ask, origin: "inherited" }], "ask"],
    ["changed tool", [{ ...call, tool: "write" }], "reply"],
    ["changed call ID", [{ ...call, call: "call-2" }], "reply"],
    ["changed tool status", [{ ...result, status: "error" }], "result"],
    ["invented text", [{ ...ask, text: "gamma" }], "ask"],
    ["reordered spans", [{ ...ask, text: "beta[redacted]alpha" }], "ask"],
    ["out of order", [call, ask], "ask"],
    ["duplicate block", [ask, ask], "ask"],
    [
      "sibling branch",
      [
        {
          id: "sibling",
          role: "assistant",
          text: "Different branch",
          origin: "new",
        },
      ],
      "sibling",
    ],
  ];
  for (const [name, blocks, entry] of cases) {
    await t.test(name, async () => {
      await saveReview(blocks);
      await assert.rejects(
        load(),
        new RegExp(`does not match source at entry ${entry} \\(`),
      );
    });
  }
});

test("review digest and lock stay valid after appending beyond the Pi endpoint", async (t) => {
  const { session, ask, result, saveReview, loadBatch, pin } = await fixture(t);
  await saveReview([ask, result]);
  await pin();
  const before = (await loadBatch()).get(session.sessionId);
  await appendFile(
    session.path,
    jsonl([message("later", "result", "assistant", "New unreviewed text")]),
  );
  assert.deepEqual((await loadBatch()).get(session.sessionId), before);
});

test("review lock rejects changed reviewed metadata or text even when still source-backed", async (t) => {
  const { rows, saveSource, ask, saveReview, load, loadBatch, pin } =
    await fixture(t);
  await saveReview([ask]);
  await pin();
  const approved = await load();
  for (const field of ["metadata", "text"]) {
    await t.test(field, async () => {
      if (field === "metadata") {
        rows[1].timestamp = "2026-01-01T00:00:01Z";
        await saveSource();
      } else {
        rows[1].timestamp = timestamp;
        await saveSource();
        await saveReview([{ ...ask, text: "beta" }]);
      }
      assert.notEqual((await load()).digest, approved.digest);
      await assert.rejects(
        loadBatch(),
        /Approved review changed since backfill/,
      );
    });
  }
});

test("only a lockless archived Pi import may retain lineage after a missing parent", async (t) => {
  const { session, rows, saveSource, ask, saveReview, load } = await fixture(t);
  const base = rows[0].cwd;
  const run = join(base, "run");
  rows[0].parentSession = "parent.jsonl";
  await saveSource();
  await saveReview([{ ...ask, origin: "inherited" }]);
  const manifest = { project: base, sessions: [session] };
  await assert.rejects(load(), /does not match source/);
  const archived = await loadReviewedBatch(run, manifest, {
    legacyImport: true,
  });
  assert.equal(archived.get(session.sessionId).blocks[0].origin, "inherited");
  // A conflicting parent is not the same as a missing one.
  await writeFile(
    join(base, "parent.jsonl"),
    jsonl([{ ...rows[0], id: "other", cwd: "/wrong-checkout" }]),
  );
  await assert.rejects(
    loadReviewedBatch(run, manifest, { legacyImport: true }),
    /does not match source/,
  );
  await rm(join(base, "parent.jsonl"));
  await saveReview([{ ...ask, origin: "unknown" }]);
  await saveReviewLock(run, [session], [(await load()).digest]);
  await saveReview([{ ...ask, origin: "inherited" }]);
  await assert.rejects(
    loadReviewedBatch(run, manifest, { legacyImport: true }),
    /does not match source/,
  );
});

test("review rejects unsupported source formats", async (t) => {
  const { ask, saveReview, load } = await fixture(t);
  await saveReview([ask]);
  await assert.rejects(
    load({ format: "unknown-v1" }),
    /Unsupported session source format: unknown-v1/,
  );
});
