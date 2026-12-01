import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, symlink } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("prepared branches retain context but distinguish identical ancestry from repeated wording", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-origin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const parent = join(dir, "parent.jsonl"),
    child = join(dir, "child.jsonl");
  const header = {
    type: "session",
    version: 3,
    id: "parent",
    cwd: "/example",
    timestamp: "2026-01-01T10:00:00Z",
  };
  const entry = (id, parentId, text) => ({
    type: "message",
    id,
    parentId,
    timestamp: header.timestamp,
    message: { role: "user", content: text },
  });
  const root = entry("a", null, "Keep it."),
    shared = entry("b", "a", "See https://secret.example"),
    own = entry("c", "b", "Keep it.");
  const save = (path, ...rows) =>
    writeFile(path, rows.map((x) => JSON.stringify(x)).join("\n"));
  const prepare = () =>
    JSON.parse(
      execFileSync(
        process.execPath,
        ["scripts/prepare-transcript.mjs", child],
        { encoding: "utf8" },
      ),
    );
  const inspect = async (ref, rows = [root, shared, own]) => {
    await save(
      child,
      {
        ...header,
        id: "child",
        ...(ref !== undefined && { parentSession: ref }),
      },
      ...rows,
    );
    return prepare().map((x) => x.origin);
  };
  await save(
    parent,
    header,
    root,
    shared,
    entry("alternate", "a", "Do not expose this sibling"),
  );
  assert.deepEqual(await inspect(parent), ["inherited", "inherited", "new"]);
  assert.deepEqual(
    prepare().map((x) => x.text),
    ["Keep it.", "See [URL omitted]", "Keep it."],
  );
  assert.deepEqual(await inspect(undefined), ["new", "new", "new"]);
  assert.deepEqual(await inspect(parent, [entry("fresh", null, "Keep it.")]), [
    "new",
  ]);
  const unknown = ["unknown", "unknown", "unknown"];
  for (const ref of ["missing.jsonl", "../other/parent.jsonl", child])
    assert.deepEqual(await inspect(ref), unknown);
  await symlink(parent, join(dir, "alias.jsonl"));
  assert.deepEqual(await inspect("alias.jsonl"), unknown);
  await save(parent, header, entry("a", null, "Different raw content"));
  assert.deepEqual(await inspect(parent), unknown);
  await save(parent, { ...header, cwd: "/other" }, root, shared);
  assert.deepEqual(await inspect(parent), unknown);
});
