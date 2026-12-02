import assert from "node:assert/strict";
import test from "node:test";
import { sessionTree } from "../scripts/select-sessions.mjs";

const row = (path, parentPath) => ({ path, parentPath, parent: !!parentPath });

test("picker groups descendants, preserving sibling order and row identity", () => {
  const root = row("a"),
    b = row("b", "a"),
    c = row("c", "a"),
    d = row("d", "b"),
    orphan = row("e", "missing");
  const tree = sessionTree([d, b, c, orphan, root]);
  assert.deepEqual(
    tree.map(({ row, label }) => label + row.path),
    ["[parent not listed] e", "a", "├─ b", "│  └─ d", "└─ c"],
  );
  assert.equal(tree[3].row, d);
});

test("cyclic parent references still show every session once", () => {
  const tree = sessionTree([row("a", "b"), row("b", "a")]);
  assert.deepEqual(
    tree.map(({ row }) => row.path),
    ["a", "b"],
  );
  assert.match(tree[0].label, /invalid lineage/);
});
