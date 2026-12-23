import assert from "node:assert/strict";
import test from "node:test";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalog } from "../lib/catalog.mjs";

const date = (n) => new Date(Date.UTC(2026, 0, n)).toISOString();
const msg = (id, parentId, content, day = 1, role = "user") => ({
  type: "message",
  id,
  parentId,
  timestamp: date(day),
  message: { role, content },
});
const name = (parentId, name) => ({
  type: "session_info",
  id: "name",
  parentId,
  timestamp: date(29),
  name,
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "weft-catalog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "sessions");
  const cacheDir = join(dir, "private");
  const [main, worktree, other] = ["repo", "linked", "repo-two"].map((path) =>
    join(dir, path),
  );
  const scopes = [main, worktree, other].map((cwd) => ({
    project: cwd === other ? "other" : "one",
    cwd,
  }));
  const config = { root, cacheDir, scopes };
  const bucket = (cwd) =>
    join(root, `--${cwd.slice(1).replaceAll("/", "-")}--`);
  for (const { cwd } of scopes) {
    mkdirSync(cwd);
    mkdirSync(bucket(cwd), { recursive: true });
  }
  const save = (cwd, id, entries, header = {}) => {
    const path = join(bucket(cwd), `${id}.jsonl`);
    const session = {
      type: "session",
      id,
      cwd,
      version: 3,
      timestamp: date(1),
      ...header,
    };
    writeFileSync(
      path,
      `${[session, ...entries].map((e) => JSON.stringify(e)).join("\n")}\n`,
    );
    return path;
  };
  const call = (op, req) => catalog({ op, ...req }, config);
  const search = (query = "", req) => call("search", { query, ...req });
  return { main, worktree, other, save, call, search, bucket, config };
}

test("a historical exchange is branch-correct, bounded and resolves to the exact checkout", async (t) => {
  const { main, worktree, save, search, call } = fixture(t);
  save(main, "decoy", [
    msg("a", null, "Browser panel"),
    msg("b", "a", "placement"),
    msg("c", "b", "lease"),
  ]);
  const path = save(worktree, "fork", [
    msg("start", null, "Browser panel"),
    msg("q", "start", "Question", 2),
    msg("split", "q", "Choose one", 3, "assistant"),
    msg("old", "split", "The placement lease expires", 4, "assistant"),
    msg("tool", "old", "Tool result", 5, "toolResult"),
    msg("then", "tool", "What next?", 6),
    msg("reply", "then", "Renew it", 7, "assistant"),
    msg("extra", "reply", "Thanks", 8),
    msg("new", "split", "Unrelated continuation", 9),
  ]);
  const bytes = readFileSync(path);
  const query = '"Placement Lease"';
  const { rows, total } = await search(query, { project: "one" });
  assert.equal(total, 1);
  const [{ id, title, ref, date: matched, hits, snippet }] = rows;
  assert.deepEqual(
    { id, title, matched, hits, snippet },
    {
      id: "fork",
      title: "Browser panel",
      matched: date(4),
      hits: 1,
      snippet: "The placement lease expires",
    },
  );
  const preview = await call("context", { query, ref });
  assert.equal(preview.historical, true);
  assert.deepEqual(
    preview.messages.map((m) => m.id),
    ["q", "split", "old", "then", "reply"],
  );
  assert.deepEqual(
    preview.messages.filter((m) => m.match).map((m) => m.id),
    ["old"],
  );
  const split = await call("context", { ref, query: "choose" });
  assert.deepEqual(
    split.messages.map((m) => m.id),
    ["start", "q", "split"],
  );
  assert.equal(split.historical, false);
  assert.deepEqual(await call("resolve", { ref }), { id, path, cwd: worktree });
  assert.deepEqual(readFileSync(path), bytes);
});

test("literal terms, quotes, filters, name-only hits, ranking and paging", async (t) => {
  const { main, worktree, other, save, search, call, config } = fixture(t);
  save(main, "A", [
    msg("q", null, "MÉMO: a+b::c? 100%_x", 1),
    msg("first", "q", "placement lease", 3, "assistant"),
    msg("next", "first", "lease without placement", 10),
    msg("later", "next", "placement lease", 5, "assistant"),
    name("later", "Saved search"),
  ]);
  save(worktree, "B", [msg("s", null, "lease or placement", 11)]);
  save(other, "C", [msg("z", null, "placement lease", 7, "assistant")]);
  const query = "placement LEASE";
  const { rows, scopes } = await search(query);
  assert.deepEqual(scopes, config.scopes);
  assert.deepEqual(
    rows.map((r) => [r.id, r.hits, r.date]),
    [
      ["C", 1, date(7)],
      ["A", 3, date(5)],
      ["B", 1, date(11)],
    ],
  );
  assert.equal(rows[0].title, "(Untitled)");
  const ref = rows[1].ref;
  const { messages } = await call("context", { ref, query, hit: 1 });
  assert.equal(messages.find((m) => m.match).id, "first");
  await assert.rejects(call("context", { ref, query, hit: 3 }), /passage/);
  assert.deepEqual((await search(query, { limit: 1, offset: 1 })).rows, [
    rows[1],
  ]);
  assert.equal((await search(query, { cwd: main })).total, 1);
  assert.equal((await search(query, { project: "one" })).total, 2);
  assert.equal(
    (await search('"placement lease"', { project: "one" })).total,
    1,
  );
  assert.equal((await search("mémo a+b::c? 100%_x")).total, 1);
  assert.equal((await search("a+b::c? 100%xx")).total, 0);
  assert.equal(
    (
      await search(query, {
        cwd: main,
        role: "assistant",
        since: date(4),
        until: date(5),
      })
    ).rows[0].hits,
    1,
  );
  assert.deepEqual(
    (await search("", { until: date(9) })).rows.map((r) => r.id),
    ["C"],
  );
  assert.deepEqual(
    (await search()).rows.map((r) => r.id),
    ["B", "A", "C"],
  );
  assert.equal((await search("saved")).rows[0].snippet, "Title: Saved search");
  assert.equal((await search("saved", { role: "assistant" })).total, 0);
  assert.ok(
    (await call("context", { ref, query: "saved" })).messages.every(
      (m) => !m.match,
    ),
  );
});

test("only masked visible text survives in hits, previews and the private disposable cache", async (t) => {
  const { main, save, search, call, config } = fixture(t);
  save(main, "visible", [
    msg(
      "user",
      null,
      '<file name="x"><file>hiddenbody</file>hiddenbody</file>\n<skill name="s">hiddenbody</skill>\nVisible question',
    ),
    msg("system", "user", "hiddenbody", 2, "system"),
    msg("tool", "system", "hiddenbody", 3, "toolResult"),
    msg(
      "assistant",
      "tool",
      [
        { type: "thinking", thinking: "hiddenbody" },
        { type: "toolCall", name: "hiddenbody", arguments: "hiddenbody" },
        { type: "image", data: "hiddenbody" },
        {
          type: "text",
          text: "Visible reply https://hiddenbody.test sk-12345678901234567890",
        },
      ],
      4,
      "assistant",
    ),
    msg("partial", "assistant", '<file name="x">hiddenbody', 5),
  ]);
  assert.equal((await search("hiddenbody")).total, 0);
  const {
    rows: [{ ref, title, hits }],
  } = await search("visible");
  assert.equal(title, "Visible question");
  assert.equal(hits, 2);
  const { messages } = await call("context", { ref, query: "visible" });
  assert.deepEqual(
    messages.map((m) => m.text),
    ["Visible question", "Visible reply [URL omitted] [credential omitted]"],
  );
  const { cacheDir } = config;
  assert.equal(statSync(cacheDir).mode & 0o077, 0);
  for (const path of readdirSync(cacheDir)) {
    assert.equal(statSync(join(cacheDir, path)).mode & 0o077, 0);
    const data = readFileSync(join(cacheDir, path));
    assert.equal(data.includes("hiddenbody"), false);
    assert.equal(data.includes("sk-12345678901234567890"), false);
  }
  rmSync(cacheDir, { recursive: true });
  assert.equal((await search("visible")).rows[0].ref, ref);
  chmodSync(cacheDir, 0o755);
  await assert.rejects(search(), /private/);
});

test("inheritance needs an authorized parent and unmodified entries, including hidden fields", async (t) => {
  const { main, other, save, search } = fixture(t);
  const root = msg("original", null, "Shared answer");
  const parentSession = save(main, "parent", [
    root,
    msg("alt", "original", "new branch"),
  ]);
  const local = msg("local", "original", "Shared answer");
  save(main, "child", [root, local], { parentSession });
  save(main, "different", [{ ...root, extra: true }], { parentSession });
  save(other, "elsewhere", [root], { parentSession });
  save(main, "independent", [root]);
  const query = "shared";
  const { rows } = await search(query);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((r) => r.hits === 1));
  assert.deepEqual(
    rows.filter((r) => r.parent).map((r) => [r.id, r.parent]),
    [["child", "parent"]],
  );
  rmSync(parentSession);
  const child = (await search(query)).rows.find((r) => r.id === "child");
  assert.equal(child.parent, undefined);
  assert.equal(child.hits, 2);
  save(main, "parent", [root]);
  assert.equal(
    (await search(query)).rows.find((r) => r.id === "child").hits,
    1,
  );
});

test("refresh replaces revisions, skips corrupt or incomplete files and removes missing sources", async (t) => {
  const { main, save, call, search } = fixture(t);
  const path = save(main, "old", [msg("a", null, "before")]);
  const ref = (await search()).rows[0].ref;
  assert.equal((await call("refresh")).unchanged, 1);
  save(main, "old", [msg("a", null, "replaced")]);
  assert.equal((await search("before")).total, 0);
  for (const op of ["context", "resolve"])
    await assert.rejects(call(op, { ref }), /Stale/);
  appendFileSync(path, '{"id":');
  save(main, "broken", [msg("a", "unknown", "invisible")]);
  save(main, "duplicate", [msg("a", null, "one"), msg("a", null, "two")]);
  const { coverage, total } = await search();
  assert.equal(total, 0);
  assert.equal(coverage.incomplete, 1);
  assert.equal(coverage.corrupt, 2);
  assert.equal(coverage.skipped, 3);
  save(main, "old", [msg("a", null, "recovered")]);
  const recovered = (await search("recovered")).rows[0];
  rmSync(path);
  assert.equal((await search()).total, 0);
  await assert.rejects(call("resolve", recovered), /missing/);
});

test("identical copies collapse but conflicts invalidate handoff across checkout filters", async (t) => {
  const { main, worktree, save, call, search, bucket } = fixture(t);
  const path = save(main, "original", [msg("a", null, "look here")]);
  copyFileSync(path, join(bucket(main), "two.jsonl"));
  const { rows, total } = await search();
  assert.equal(total, 1);
  assert.equal((await call("resolve", rows[0])).path, path);
  const duplicate = save(worktree, "original", [msg("a", null, "elsewhere")]);
  const conflict = await search("look", { cwd: main });
  assert.equal(conflict.coverage.conflicting, 2);
  assert.equal(conflict.rows[0].conflict, true);
  for (const op of ["context", "resolve"])
    await assert.rejects(call(op, rows[0]), /conflicting/);
  appendFileSync(duplicate, '{"partial":');
  await assert.rejects(call("resolve", rows[0]), /conflicting/);
});

test("unapproved, symlinked, revoked and missing checkouts cannot redirect lookup", async (t) => {
  const { main, worktree, other, config, save, search, call, bucket } =
    fixture(t);
  const path = save(main, "approved", [msg("ok", null, "allowed")]);
  save(main, "wrong", [msg("wrong", null, "decoy")], { cwd: other });
  symlinkSync(path, join(bucket(main), "alias.jsonl"));
  rmSync(bucket(worktree), { recursive: true });
  symlinkSync(bucket(main), bucket(worktree));
  const { rows, total, coverage } = await search();
  assert.equal(total, 1);
  assert.equal(coverage.excluded, 3);
  assert.equal((await search("decoy")).total, 0);
  const { ref } = rows[0];
  await assert.rejects(call("resolve", { ref: path }), /unauthorized/);
  rmSync(main, { recursive: true });
  assert.equal((await search()).total, 1);
  assert.equal((await call("context", { ref })).messages[0].id, "ok");
  await assert.rejects(call("resolve", { ref }), /checkout/);
  symlinkSync(other, main);
  await assert.rejects(call("resolve", { ref }), /checkout/);
  config.scopes.shift();
  assert.equal((await search("", { cwd: main })).total, 0);
  await assert.rejects(call("context", { ref }), /unauthorized/);
});
