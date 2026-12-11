import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const localProfile = {
  activeProfile: "local",
  profiles: {
    local: {
      provider: "ollama",
      endpoint: "http://127.0.0.1:11434",
      inference: { model: "qwen3:8b", contextTokens: 8192 },
      embeddings: { model: "embeddinggemma" },
    },
  },
};
const fetchTripwire = `data:text/javascript,${encodeURIComponent(`
  globalThis.fetch = () => { throw new Error('unexpected fetch'); };
`)}`;

async function fixture(t, config = JSON.stringify(localProfile)) {
  const dir = await mkdtemp(join(tmpdir(), "weft-hosted-guard-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "weft"));
  await writeFile(join(dir, "weft", "config.json"), config);
  return {
    dir,
    run: (...args) =>
      spawnSync(process.execPath, ["--import", fetchTripwire, ...args], {
        cwd: root,
        env: { ...process.env, XDG_CONFIG_HOME: dir, OPENAI_API_KEY: "test" },
        encoding: "utf8",
      }),
  };
}

function assertBlocked(result, operation) {
  assert.equal(result.status, 1, result.stderr);
  assert.ok(result.stderr.includes(operation), result.stderr);
  assert.match(result.stderr, /OpenAI profile.+active Ollama profile/);
  assert.doesNotMatch(result.stderr, /unexpected fetch/);
}

test("live, replay and relationship providers reject local before sending", async (t) => {
  const { run } = await fixture(t);
  const result = run(
    "--input-type=module",
    "-e",
    `import assert from 'node:assert/strict';
     import { createOpenAIDecider } from './lib/decision-replay.mjs';
     import { classifyEntrySignals } from './lib/entry-signals.mjs';
     import { requestDraft } from './lib/live-worker.mjs';
     import { judgeSemanticPair, judgeTakeawayRelation } from './lib/judge-takeaway-relation.mjs';
     const context = {
       currentTurn: { id: 'turn', entries: [{ id: 'e', role: 'user', text: 'reviewed' }] },
       outstandingQuestions: [],
     };
     const blocked = /OpenAI profile.+active Ollama profile/;
     await assert.rejects(createOpenAIDecider('test')(context), blocked);
     await assert.rejects(classifyEntrySignals(context, {apiKey: 'test'}), blocked);
     await assert.rejects(requestDraft({}, {apiKey: 'test'}), blocked);
     await assert.rejects(judgeSemanticPair({}, {}), blocked);
     await assert.rejects(judgeTakeawayRelation({}, {}), blocked);`,
  );
  assert.equal(result.status, 0, result.stderr);
});

test("empty decision and signal routes do not read model configuration", async (t) => {
  const { run } = await fixture(t, "not JSON");
  const result = run(
    "--input-type=module",
    "-e",
    `import assert from 'node:assert/strict';
     import { createOpenAIDecider } from './lib/decision-replay.mjs';
     import { classifyEntrySignals } from './lib/entry-signals.mjs';
     const context = { currentTurn: { entries: [] } };
     assert.deepEqual(await createOpenAIDecider()(context), {candidates: [], opened: [], closed: []});
     assert.deepEqual(await classifyEntrySignals(context, {}), {standalone: [], comparisons: [], edges: []});`,
  );
  assert.equal(result.status, 0, result.stderr);
});

test("standalone and experimental executables block hosted model paths", async (t) => {
  const { dir, run } = await fixture(t);
  const ids = join(dir, "ids.json");
  await writeFile(ids, '["approved"]');
  const batch = join(dir, "run");
  const session = join(batch, "s");
  await mkdir(session, { recursive: true });
  const transcript = join(session, "reviewed.transcript.json");
  const takeaways = join(session, "classified.json");
  await writeFile(transcript, "[]");
  await writeFile(takeaways, '{"takeaways":[{"text":"reviewed"}]}');
  await writeFile(join(batch, "relationships.json"), '{"edges":[]}');
  for (const [operation, ...args] of [
    [
      "Standalone takeaway extraction",
      "scripts/extract-takeaways.mjs",
      transcript,
    ],
    [
      "Standalone takeaway classification",
      "scripts/classify-takeaways.mjs",
      takeaways,
      transcript,
    ],
    [
      "Standalone takeaway consolidation",
      "scripts/consolidate-takeaways.mjs",
      batch,
      "s",
    ],
    [
      "Standalone takeaway indexing",
      "scripts/index-takeaways.mjs",
      join(dir, "db"),
      ids,
    ],
    ["Scope conflict benchmark", "tests/scope-v8/probe-conflict.mjs"],
    ["Task routing benchmark", "tests/task-routing-v10/probe.mjs"],
  ]) {
    assertBlocked(run(...args), operation);
  }
  await writeFile(takeaways, '{"takeaways":[]}');
  await writeFile(join(dir, "weft", "config.json"), "not JSON");
  const empty = run("scripts/classify-takeaways.mjs", takeaways, transcript);
  assert.equal(empty.status, 0, empty.stderr);
  assert.deepEqual(JSON.parse(empty.stdout), { takeaways: [] });
});

test("standalone run embeddings block approved text but still write empty artifacts offline", async (t) => {
  const { dir, run } = await fixture(t);
  const batch = join(dir, "run");
  const session = join(batch, "s");
  const result = join(session, "result.json");
  await mkdir(session, { recursive: true });
  await writeFile(
    join(dir, "manifest.json"),
    '{"sessions":[{"sessionId":"s"}]}',
  );
  await writeFile(result, '{"takeaways":[{"text":"reviewed"}]}');
  const embed = () =>
    run("scripts/embed-run-takeaways.mjs", batch, "--approve");
  assertBlocked(embed(), "Standalone run takeaway embedding");

  await writeFile(result, '{"takeaways":[]}');
  await writeFile(join(dir, "weft", "config.json"), "not JSON");
  const empty = embed();
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /Wrote embeddings for 1 of 1/);
  const complete = embed();
  assert.equal(complete.status, 0, complete.stderr);
  assert.match(complete.stdout, /Wrote embeddings for 0 of 1/);
});
