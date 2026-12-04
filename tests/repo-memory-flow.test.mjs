import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import register from "../extensions/weft-mem.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
test("explicit and implicit repo imports share worktree memory, not clone memory", async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), "weft-repo-flow-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  for (const key of ["WEFT_DB_PATH", "WEFT_PROJECT"]) {
    const old = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (old !== undefined) process.env[key] = old;
    });
  }
  const repo = join(scratch, "main"),
    feature = join(scratch, "feature"),
    clone = join(scratch, "clone");
  const git = (cwd, ...args) =>
    execFileSync("git", args, { cwd, stdio: "pipe" });
  git(scratch, "init", "-q", "-b", "main", repo);
  git(
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--allow-empty",
    "-qm",
    "fixture",
  );
  git(repo, "worktree", "add", "-qb", "topic", feature);
  git(scratch, "clone", "-q", repo, clone);
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const init = (cwd) =>
    execFileSync(process.execPath, [join(root, pkg.bin.weft), "init"], { cwd });
  const nested = join(repo, "src");
  await mkdir(nested);
  init(repo);
  init(nested);
  const base = join(scratch, "batch"),
    run = join(base, "run");
  await mkdir(join(run, "demo"), { recursive: true });
  const json = (file, data) => writeFile(file, JSON.stringify(data));
  const reviewed = {
    id: "entry",
    role: "user",
    text: "Evidence from the feature checkout.",
  };
  const msg = {
    type: "message",
    id: reviewed.id,
    parentId: null,
    timestamp: "2026-01-01T10:00:00Z",
    message: { role: reviewed.role, content: reviewed.text },
  };
  const raw = join(base, "session.jsonl");
  await writeFile(
    raw,
    [
      {
        type: "session",
        version: 3,
        id: "demo",
        cwd: feature,
        timestamp: msg.timestamp,
      },
      msg,
    ]
      .map((r) => JSON.stringify(r))
      .join("\n"),
  );
  await json(join(base, "manifest.json"), {
    project: feature,
    sessions: [{ sessionId: "demo", path: raw, transcript: "reviewed.json" }],
  });
  await json(join(base, "reviewed.json"), [reviewed]);
  await json(join(run, "relationships.json"), { edges: [] });
  const takeawayText = "Feature memory";
  await json(join(run, "demo/result.json"), {
    takeaways: [
      {
        text: takeawayText,
        scope: "project",
        evidence: ["entry"],
        entities: [],
        openQuestions: [],
        scores: { event: 1, fact: 0, howTo: 0, preference: 0 },
      },
    ],
  });
  await json(join(run, "demo/embeddings.json"), {
    embeddings: [
      {
        embedding: [1, ...Array(1535).fill(0)],
        embeddingModel: "text-embedding-3-small",
        embeddingTextHash: createHash("sha256")
          .update(takeawayText, "utf8")
          .digest("hex"),
      },
    ],
  });
  const importRun = (...destination) =>
    execFileSync(
      process.execPath,
      [join(root, "scripts/import-session-graph.mjs"), run, ...destination],
      { cwd: feature },
    );
  importRun(join(repo, ".git", "weft", "memory.lbdb"));
  importRun();
  let tool;
  register({
    on() {},
    registerTool(x) {
      tool = x;
    },
  });
  const call = async (cwd, args) =>
    (await tool.execute("test", args, undefined, undefined, { cwd })).details;
  const evidence = { evidenceFor: ["demo/takeaway-1"] };
  const { rows } = await call(nested, evidence);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].excerpt, "Evidence from the feature checkout.");
  const session = await call(nested, {
    cypher: "MATCH (s:Session) RETURN s.cwd AS cwd,s.project AS project",
  });
  assert.equal(session.rows[0].cwd, feature);
  assert.equal(session.rows[0].project, join(repo, ".git"));
  await assert.rejects(call(clone, evidence), /init/i);
  init(clone);
  assert.deepEqual((await call(clone, evidence)).rows, []);
  await assert.rejects(
    call(scratch, { cypher: "MATCH (t:Takeaway) RETURN t.id" }),
  );
});
