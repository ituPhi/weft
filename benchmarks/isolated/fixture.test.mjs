import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { database, key, seed } from "./synthetic-fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const mounted = "/sandbox/project/.git";

async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), "weft-fixture-test-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const output = join(home, "output");
  await mkdir(output);
  return { path: join(home, "source.lbdb"), output };
}

function stage(output, path = "") {
  return spawnSync(
    "python3",
    [
      "-c",
      `
import sys
from pathlib import Path
from benchmarks.isolated.fixture import stage
out, db, key = sys.argv[1:]
print(stage(Path(out), Path(db) if db else None, key if db else None, Path('/sandbox/project')))
`,
      output,
      path,
      key,
    ],
    { cwd: root, encoding: "utf8" },
  );
}

test("stages distinct private Git metadata without templates or source files", async (t) => {
  const { output } = await setup(t);
  const first = stage(output);
  const second = stage(output);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.notEqual(first.stdout, second.stdout);
  const git = first.stdout.trim();
  assert.deepEqual((await readdir(git)).sort(), ["HEAD", "objects", "refs"]);
  assert.equal((await stat(join(git, ".."))).mode & 0o777, 0o700);
  const probe = spawnSync("git", ["rev-parse", "--absolute-git-dir"], {
    cwd: join(git, ".."),
    encoding: "utf8",
    env: { PATH: process.env.PATH },
  });
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(probe.stdout.trim(), git);
});

test("only the copied graph is remapped, with a persisted scoped citation", async (t) => {
  const { path, output } = await setup(t);
  await seed(path);
  const original = await readFile(path);
  const result = stage(output, path);
  assert.equal(result.status, 0, result.stderr);
  const copy = join(result.stdout.trim(), "..", "experiment.lbdb");
  assert.notEqual((await stat(copy)).ino, (await stat(path)).ino);
  assert.deepEqual(await readFile(path), original);
  await database(copy, true, async (_connection, query) => {
    for (const label of ["Session", "Entry", "Finding"]) {
      assert.deepEqual(
        await query(`MATCH (n:${label}) RETURN n.project AS project`),
        [{ project: mounted }],
      );
    }
    assert.deepEqual(
      await query(
        `MATCH (s:Session {project:'${mounted}'})-[:HAS_TAKEAWAY]->(t:Takeaway)-[:CITES]->(e:Entry) WHERE e.sessionId = s.id RETURN t.id AS takeaway, e.id AS entry`,
      ),
      [{ takeaway: "t", entry: "e" }],
    );
  });
});

for (const [label, query, error] of [
  [
    "cross-project rows",
    "MATCH (n:Finding) SET n.project = '/another'",
    /Unexpected or missing Finding project/,
  ],
  [
    "ambiguous ownership",
    `MATCH (t:Takeaway) CREATE (:Session {id:'other', project:'${key}'})-[:HAS_TAKEAWAY]->(t)`,
    /Ambiguous takeaway ownership/,
  ],
  [
    "out-of-scope evidence",
    "MATCH (e:Entry) SET e.sessionId = 'other'",
    /out-of-scope citation/,
  ],
  [
    "missing evidence",
    "MATCH (:Takeaway)-[r:CITES]->(:Entry) DELETE r",
    /Missing or out-of-scope citation/,
  ],
  [
    "incompatible schema",
    "MATCH (m:WeftSchema) SET m.version = 1",
    /Expected Weft schema/,
  ],
  ["WAL sidecar", null, /has a WAL/],
]) {
  test(`refuses ${label} and removes incomplete staging`, async (t) => {
    const { path, output } = await setup(t);
    await seed(path, query);
    if (!query) await writeFile(`${path}.wal`, "uncheckpointed");
    const result = stage(output, path);
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert.deepEqual(await readdir(output), []);
  });
}
