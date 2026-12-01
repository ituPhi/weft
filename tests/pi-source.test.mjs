import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readPiSession } from "../lib/pi-source.mjs";

test("Pi source selects an inclusive branch endpoint and projects only review blocks", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "weft-pi-source-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const path = join(cwd, "session.jsonl");
  const timestamp = "2026-01-01T00:00:00Z";
  const header = { type: "session", version: 2, id: "session", cwd, timestamp };
  const message = (id, parentId, role, content, extra) => ({
    id,
    parentId,
    type: "message",
    timestamp,
    message: { role, content, ...extra },
  });
  const rows = [
    header,
    message("ask", null, "user", "See https://example.org/secret"),
    message("run", "ask", "assistant", [
      { type: "thinking", thinking: "secret" },
      {
        type: "toolCall",
        name: "read",
        id: "native-call",
        arguments: { secret: true },
      },
    ]),
    message("got", "run", "toolResult", "secret", {
      toolCallId: "native-call",
      isError: true,
    }),
    message("other", "ask", "assistant", "another branch"),
  ];
  const save = () =>
    writeFile(path, rows.map((row) => JSON.stringify(row)).join("\n"));
  await save();
  const selected = await readPiSession(path, "got");
  assert.equal(selected.nativeSessionId, "session");
  assert.equal(selected.startedAt, timestamp);
  assert.deepEqual(
    selected.entries.flatMap(({ blocks }) => blocks),
    [
      { id: "ask", role: "user", text: "See [URL omitted]", origin: "new" },
      {
        id: "run",
        role: "assistant",
        tool: "read",
        call: "call-1",
        origin: "new",
      },
      {
        id: "got",
        role: "toolResult",
        call: "call-1",
        status: "error",
        origin: "new",
      },
    ],
  );
  assert.deepEqual(
    (await readPiSession(path)).entries.map(({ id }) => id),
    ["ask", "other"],
  );
  await assert.rejects(
    readPiSession(path, "missing"),
    /Unknown Pi branch endpoint/,
  );
  delete rows[1].timestamp;
  await save();
  await assert.rejects(readPiSession(path), /Invalid Pi session entry/);
});
