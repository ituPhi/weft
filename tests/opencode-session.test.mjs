import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readOpenCodeSession } from "../lib/opencode-session.mjs";

const sid = "ses_fixture";
const iso = (ms) => new Date(ms).toISOString();
function fixture() {
  const message = (id, role, created, parts, extra) => ({
    info: { id, sessionID: sid, role, time: { created }, ...extra },
    parts: parts.map(([name, attributes]) => ({
      id: `prt_${name}`,
      messageID: id,
      sessionID: sid,
      ...attributes,
    })),
  });
  const text = (text, flags) => ({ type: "text", text, ...flags });
  const tool = (status, time) => ({
    type: "tool",
    tool: "example",
    callID: `private-${status}`,
    state: { status, time, input: "secret", output: "secret", error: "secret" },
  });
  return {
    info: { id: sid, directory: "/example", time: { created: 10 } },
    messages: [
      message(
        "msg_user",
        "user",
        20,
        [
          ["ztext", text("  See https://example.test.  ")],
          ["asynthetic", text("secret", { synthetic: true })],
          ["bignored", text("secret", { ignored: true })],
          ["cfile", { type: "file", url: "secret" }],
        ],
        { summary: { body: "secret" } },
      ),
      message("msg_asst", "assistant", 30, [
        ["reason", { type: "reasoning", text: "secret" }],
        ["complete", tool("completed", { start: 31, end: 32 })],
        ["failure", tool("error", { start: 33, end: 34 })],
        ["run", tool("running")],
        ["reply", text("Done.", { time: { start: 35, end: 36 } })],
      ]),
      message("msg_summary", "assistant", 40, [["summary", text("secret")]], {
        summary: true,
      }),
    ],
  };
}

async function reader(t) {
  const dir = await mkdtemp(join(tmpdir(), "weft-opencode-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return async (data, through) => {
    const path = join(dir, "export.json");
    await writeFile(path, JSON.stringify(data));
    return readOpenCodeSession(path, through);
  };
}

test("projects only reviewable evidence, preserving order and native IDs", async (t) => {
  const read = await reader(t);
  const result = await read(fixture());
  const entry = (id, ms, role, fields) => ({
    id,
    timestamp: iso(ms),
    role,
    origin: "unknown",
    blocks: [{ id, role, ...fields, origin: "unknown" }],
  });
  assert.deepEqual(result, {
    nativeSessionId: sid,
    cwd: "/example",
    startedAt: iso(10),
    entries: [
      entry("prt_ztext", 20, "user", { text: "See [URL omitted]" }),
      entry("prt_complete:call", 31, "assistant", {
        tool: "example",
        call: "call-1",
      }),
      entry("prt_complete:result", 32, "toolResult", {
        status: "returned",
        call: "call-1",
      }),
      entry("prt_failure:call", 33, "assistant", {
        tool: "example",
        call: "call-2",
      }),
      entry("prt_failure:result", 34, "toolResult", {
        status: "error",
        call: "call-2",
      }),
      entry("prt_run:call", 30, "assistant", {
        tool: "example",
        call: "call-3",
      }),
      entry("prt_reply", 36, "assistant", { text: "Done." }),
    ],
  });
});

test("accepts path-safe client-supplied native IDs", async (t) => {
  const read = await reader(t);
  const input = fixture();
  const first = input.messages[0];
  first.info.id = "msg_client_01";
  for (const part of first.parts) part.messageID = first.info.id;
  first.parts[0].id = "prt_client_01-a";
  assert.equal((await read(input)).entries[0].id, first.parts[0].id);
});

test("applies both kinds of revert before selecting an inclusive endpoint", async (t) => {
  const read = await reader(t);
  const input = fixture();
  const ids = async (through) =>
    (await read(input, through)).entries.map(({ id }) => id);
  input.info.revert = { messageID: "msg_asst" };
  assert.deepEqual(await ids(), ["prt_ztext"]);
  input.info.revert.partID = "prt_failure";
  assert.deepEqual(await ids(), [
    "prt_ztext",
    "prt_complete:call",
    "prt_complete:result",
  ]);
  assert.deepEqual(await ids("prt_complete:call"), [
    "prt_ztext",
    "prt_complete:call",
  ]);
  await assert.rejects(ids("prt_failure:call"), /selected entry/);
  input.info.revert.partID = "prt_ztext";
  await assert.rejects(ids(), /revert target/);
  input.info.revert = { messageID: "msg_missing" };
  await assert.rejects(ids(), /revert target/);
});

test("rejects malformed IDs, ownership, review flags and timestamps", async (t) => {
  const read = await reader(t);
  for (const [mutate, expected] of [
    [
      (x) => {
        x.info.id = "../traversal";
      },
      /session ID/,
    ],
    [
      (x) => {
        x.info.directory = "relative";
      },
      /checkout directory/,
    ],
    [
      (x) => {
        x.info.time.created = "10";
      },
      /timestamp/,
    ],
    [
      (x) => {
        x.messages[1].info.id = "msg_user";
      },
      /duplicate message/,
    ],
    [
      (x) => {
        x.messages[1].info.sessionID = "ses_other";
      },
      /foreign/,
    ],
    [
      (x) => {
        x.messages[0].parts[0].messageID = "msg_other";
      },
      /foreign/,
    ],
    [
      (x) => {
        x.messages[0].parts[0].id = "prt_cfile";
      },
      /duplicate part/,
    ],
    [
      (x) => {
        x.messages[0].parts[0].ignored = "false";
      },
      /text part/,
    ],
    [
      (x) => {
        x.messages[1].info.summary = "true";
      },
      /summary flag/,
    ],
    [
      (x) => {
        delete x.messages[1].parts[1].state.time.end;
      },
      /timestamp/,
    ],
    [
      (x) => {
        x.messages[1].parts[1].state.time.end = 8.65e15;
      },
      /timestamp/,
    ],
  ]) {
    const input = fixture();
    mutate(input);
    await assert.rejects(read(input), expected);
  }
});
