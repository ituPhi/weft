import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(
  new URL("../scripts/export-opencode-batches.mjs", import.meta.url),
);
const roots = ["ses_z", "ses_a", "ses_m", "ses_b", "ses_x"];

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "weft-opencode-batches-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, "checkout with spaces");
  const output = join(dir, "output");
  const log = join(dir, "calls.jsonl");
  const config = join(dir, "fixture.json");
  const other = `${project}-linked`;
  const list = [
    { id: "ses_other", directory: other },
    { id: roots[0], directory: project },
    { id: "ses_nested", directory: join(project, "subdir") },
    ...roots.slice(1).map((id) => ({ id, directory: project })),
  ];
  await Promise.all([
    mkdir(project),
    mkdir(other),
    writeFile(log, ""),
    writeFile(config, JSON.stringify(list)),
  ]);
  await writeFile(
    join(dir, "opencode"),
    `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.FIXTURE_LOG, JSON.stringify(args) + "\\n");
const list = JSON.parse(readFileSync(process.env.FIXTURE_CONFIG, "utf8"));
if (args[0] === "session" && args[1] === "list") {
  const count = Number(args[args.indexOf("--max-count") + 1]);
  console.log(JSON.stringify(list.slice(0, count)));
} else if (args[0] === "export") {
  const session = list.find(({ id }) => id === args[1]);
  if (!session || (args[1] === "ses_b" && process.env.FIXTURE_FAULT === "failed export")) process.exit(1);
  const id = args[1] === "ses_b" && process.env.FIXTURE_FAULT === "wrong identity" ? "ses_wrong" : session.id;
  const messageID = "msg_fixture";
  console.log(JSON.stringify({
    info: { ...session, id, time: { created: 10 } },
    messages: [{
      info: { id: messageID, sessionID: id, role: "user", time: { created: 20 } },
      parts: [{ id: "prt_fixture", sessionID: id, messageID, type: "text", text: "Review " + id }],
    }],
  }));
} else {
  process.exit(2);
}
`,
    { mode: 0o700 },
  );
  return {
    project,
    output,
    log,
    run(args = [], fault = "") {
      const result = spawnSync(
        process.execPath,
        [script, project, output, ...args],
        {
          cwd: dir,
          env: {
            PATH: [dir, process.env.PATH].join(delimiter),
            HOME: dir,
            FIXTURE_CONFIG: config,
            FIXTURE_LOG: log,
            FIXTURE_FAULT: fault,
          },
          encoding: "utf8",
          timeout: 15_000,
        },
      );
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      return result;
    },
  };
}

async function assertCalls(log, ids) {
  const calls = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const [list, ...exports] = calls;
  assert.deepEqual(list.slice(0, 2), ["session", "list"]);
  const options = [];
  for (let i = 2; i < list.length; i++) {
    const key = list[i];
    options.push(key);
    if (key === "--format") assert.equal(list[++i], "json");
    if (key === "--max-count") assert.match(list[++i], /^[1-9]\d*$/);
  }
  assert.deepEqual(options.sort(), ["--format", "--max-count", "--pure"]);
  assert.deepEqual(
    exports,
    ids.map((id) => ["export", id, "--pure"]),
  );
}

async function readPrivateJson(path) {
  const stat = await lstat(path);
  assert.ok(stat.isFile(), `${path} must be a regular file`);
  assert.equal(stat.mode & 0o077, 0, `${path} must be private`);
  return JSON.parse(await readFile(path, "utf8"));
}

async function assertBatch({ project, output }, name, ids) {
  const batch = join(output, name);
  const manifest = await readPrivateJson(join(batch, "manifest.json"));
  assert.equal(manifest.project, project);
  assert.deepEqual(
    manifest.sessions.map(({ sessionId }) => sessionId),
    ids.map((id) => `opencode-${id}`),
  );
  for (const { format, path, sessionId, transcript } of manifest.sessions) {
    assert.equal(format, "opencode-export-v1");
    assert.ok(isAbsolute(path));
    assert.ok(!isAbsolute(transcript));
    const raw = await readPrivateJson(path);
    assert.equal(raw.info.directory, project);
    const review = await readPrivateJson(resolve(batch, transcript));
    assert.equal(sessionId, `opencode-${raw.info.id}`);
    assert.ok(JSON.stringify(review).includes(`Review ${raw.info.id}`));
  }
}

for (const [description, options, batches] of [
  ["exports all reported roots by default", [], [roots]],
  [
    "limits after filtering and batches in list order",
    ["--batch-size", "2", "--limit", "3"],
    [roots.slice(0, 2), roots.slice(2, 3)],
  ],
]) {
  test(description, async (t) => {
    const setup = await fixture(t);
    const result = setup.run(options);
    assert.equal(result.status, 0, result.stderr);
    const names = batches.map(
      (_, i) => `batch-${String(i + 1).padStart(3, "0")}`,
    );
    assert.deepEqual((await readdir(setup.output)).sort(), names);
    for (const [i, ids] of batches.entries())
      await assertBatch(setup, names[i], ids);
    await assertCalls(setup.log, batches.flat());
  });
}

test("dry-run lists without exporting or creating the output directory", async (t) => {
  const setup = await fixture(t);
  const result = setup.run(["--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  await assert.rejects(lstat(setup.output), { code: "ENOENT" });
  await assertCalls(setup.log, []);
});

for (const fault of ["wrong identity", "failed export"]) {
  test(`${fault} leaves no manifest for the incomplete batch`, async (t) => {
    const setup = await fixture(t);
    assert.notEqual(setup.run(["--batch-size", "2"], fault).status, 0);
    await assert.rejects(
      lstat(join(setup.output, "batch-002", "manifest.json")),
      { code: "ENOENT" },
    );
    await assertBatch(setup, "batch-001", roots.slice(0, 2));
    await assertCalls(setup.log, roots.slice(0, 4));
  });
}

test("never overwrites an existing output directory", async (t) => {
  const setup = await fixture(t);
  const batch = join(setup.output, "batch-001");
  const manifest = join(batch, "manifest.json");
  await mkdir(batch, { recursive: true });
  await writeFile(manifest, "existing manifest\n");
  assert.notEqual(setup.run().status, 0);
  assert.equal(await readFile(manifest, "utf8"), "existing manifest\n");
  assert.deepEqual(await readdir(batch), ["manifest.json"]);
  assert.deepEqual(await readdir(setup.output), ["batch-001"]);
});
