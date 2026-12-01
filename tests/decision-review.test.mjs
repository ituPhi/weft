import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareDecisionReview } from "../lib/decision-review.mjs";

const header = { type: "session", version: 3, id: "session", cwd: "/project" };
const text = (value) => ({ type: "text", text: value });
const message = (id, parentId, role, content, extra = {}) => ({
  type: "message",
  id,
  parentId,
  message: { role, content, ...extra },
});
const toolCall = (id, name) => ({
  type: "toolCall",
  id,
  name,
  arguments: { hidden: "ARGUMENT" },
});

async function sessionFile(t, ...entries) {
  const dir = await mkdtemp(join(tmpdir(), "weft-review-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  await writeFile(
    path,
    `${[header, ...entries].map((row) => JSON.stringify(row)).join("\n")}\n`,
  );
  return path;
}

test("reviews only the selected branch and omits unfinished turns", async (t) => {
  const path = await sessionFile(
    t,
    message("user", null, "user", "question"),
    message("fork", "user", "assistant", [text("other branch")], {
      stopReason: "stop",
    }),
    message("answer", "user", "assistant", [text("answer")], {
      stopReason: "stop",
    }),
    message("next", "answer", "user", "next question"),
    message("aborted", "next", "assistant", [text("partial")], {
      stopReason: "aborted",
    }),
    message("calling", "aborted", "assistant", [toolCall("raw", "read")], {
      stopReason: "toolUse",
    }),
    message("returned", "calling", "toolResult", [text("tool output")], {
      toolCallId: "raw",
    }),
  );

  assert.deepEqual(await prepareDecisionReview(path), {
    version: 1,
    sessionId: "session",
    project: "/project",
    leafId: "returned",
    turns: [
      {
        id: "user",
        entries: [
          { id: "user", role: "user", text: "question" },
          { id: "answer", role: "assistant", text: "answer" },
        ],
      },
    ],
  });
  for (const leaf of ["next", "aborted", "calling"]) {
    const { leafId, turns } = await prepareDecisionReview(path, leaf);
    assert.equal(leafId, leaf);
    assert.deepEqual(
      turns.map((turn) => turn.id),
      ["user"],
    );
  }
  const fork = await prepareDecisionReview(path, "fork");
  assert.equal(fork.leafId, "fork");
  assert.equal(fork.turns[0].entries.at(-1).text, "other branch");
  await assert.rejects(
    prepareDecisionReview(path, "missing"),
    /Invalid branch/,
  );
});

test("pairs results by raw call ID and keeps a redacted, bounded outer preview", async (t) => {
  const path = await sessionFile(
    t,
    message("user", null, "user", "question"),
    message(
      "calls",
      "user",
      "assistant",
      [
        text("checking"),
        { type: "thinking", thinking: "REASONING" },
        toolCall("raw-parallel", "parallel"),
        toolCall("raw-read", "read"),
      ],
      { stopReason: "toolUse" },
    ),
    message("read", "calls", "toolResult", [text("read error")], {
      toolCallId: "raw-read",
      toolName: "not-the-matched-tool",
      isError: true,
    }),
    message(
      "parallel",
      "read",
      "toolResult",
      [
        text(
          `child errors at https://private.example/path sk-abcdefghijklmnopqrst\n${"x".repeat(3000)}`,
        ),
        { type: "image", data: "IMAGE" },
      ],
      {
        toolCallId: "raw-parallel",
        details: { children: ["HIDDEN DETAIL"] },
        isError: false,
      },
    ),
    message(
      "done",
      "parallel",
      "assistant",
      [text("finished"), text("summary")],
      { stopReason: "stop" },
    ),
  );

  const { turns } = await prepareDecisionReview(path);
  assert.equal(turns.length, 1);
  const { entries } = turns[0];
  assert.deepEqual(entries.slice(1, 5), [
    { id: "calls", role: "assistant", text: "checking" },
    { id: "calls", role: "assistant", tool: "parallel", call: "call-1" },
    { id: "calls", role: "assistant", tool: "read", call: "call-2" },
    {
      id: "read",
      role: "toolResult",
      tool: "read",
      call: "call-2",
      status: "error",
      text: "read error",
    },
  ]);
  const { text: preview, ...outer } = entries[5];
  assert.deepEqual(outer, {
    id: "parallel",
    role: "toolResult",
    tool: "parallel",
    call: "call-1",
    status: "returned",
    truncated: true,
  });
  assert.match(
    preview,
    /^child errors at \[URL omitted\] \[credential omitted\]\nx+$/,
  );
  assert.equal(preview.length, 2000);
  assert.deepEqual(entries.slice(6), [
    { id: "done", role: "assistant", text: "finished" },
    { id: "done", role: "assistant", text: "summary" },
  ]);
  assert.doesNotMatch(
    JSON.stringify(turns),
    /REASONING|ARGUMENT|IMAGE|HIDDEN DETAIL|raw-/,
  );
});
