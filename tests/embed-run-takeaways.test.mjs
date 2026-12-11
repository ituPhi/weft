import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validateTakeawayEmbedding } from "../dist/takeaway-search.js";

const script = fileURLToPath(
  new URL("../scripts/embed-run-takeaways.mjs", import.meta.url),
);
const preload = `data:text/javascript,${encodeURIComponent(`
  import { appendFileSync, writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  globalThis.fetch = async (url, { body }) => {
    const { input, model } = JSON.parse(body);
    appendFileSync(process.env.TRACE, JSON.stringify(input) + '\\n');
    if (process.env.INVALIDATE_CONFIG === '1') {
      writeFileSync(join(process.env.XDG_CONFIG_HOME, 'weft', 'config.json'), 'not JSON');
    }
    const data = input.map((text, index) => ({ index, embedding: [text.length / 10, ...Array(1535).fill(0)] })).reverse();
    return Response.json({ model: input.includes(process.env.BAD_MODEL_TEXT) ? 'wrong' : model, data });
  };
`)}`;

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), "weft-embed-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const run = join(base, "run");
  await mkdir(join(base, "weft"));
  const trace = join(base, "trace");
  const artifact = (id) => join(run, id, "embeddings.json");
  const result = (id) => join(run, id, "result.json");
  const results = {
    first: [" one ", "second"],
    empty: [],
    last: ["retry"],
    unlisted: ["not approved"],
  };
  for (const [id, texts] of Object.entries(results)) {
    await mkdir(join(run, id), { recursive: true });
    await writeFile(
      result(id),
      JSON.stringify({
        takeaways: texts.map((text) => ({ text, evidence: "private" })),
        consolidation: "private",
      }),
    );
  }
  const sessions = ["first", "empty", "last"].map((sessionId) => ({
    sessionId,
    transcript: "do not read",
  }));
  await writeFile(join(base, "manifest.json"), JSON.stringify({ sessions }));
  const exec = (
    approval = "--approve",
    badModelText = "",
    flags = [],
    invalidateConfig = false,
  ) =>
    spawnSync(
      process.execPath,
      ["--import", preload, script, run, ...flags, approval],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          OPENAI_API_KEY: "mock",
          XDG_CONFIG_HOME: base,
          INVALIDATE_CONFIG: invalidateConfig ? "1" : "0",
          TRACE: trace,
          BAD_MODEL_TEXT: badModelText,
        },
      },
    );
  return { artifact, exec, result, run, trace, results };
}

test("embeds only approved manifest takeaway texts, preserves order and retries missing artifacts", async (t) => {
  const { artifact, exec, trace, results } = await fixture(t);
  assert.notEqual(exec("--no").status, 0);
  await assert.rejects(readFile(trace), { code: "ENOENT" });

  const failed = exec("--approve", "retry");
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /unexpected embedding model/);
  await assert.rejects(readFile(artifact("last")), { code: "ENOENT" });
  const first = await readFile(artifact("first"), "utf8");
  const { embeddings } = JSON.parse(first);
  for (const [index, text] of results.first.entries()) {
    const record = validateTakeawayEmbedding(text, embeddings[index]);
    assert.equal(record.embedding[0], Math.fround(text.length / 10));
  }
  assert.throws(
    () => validateTakeawayEmbedding("edited", embeddings[0]),
    /Invalid takeaway embedding/,
  );
  for (const bad of [0.1, Infinity, "1", 0]) {
    const embedding = [...embeddings[0].embedding];
    embedding[0] = bad;
    assert.throws(
      () =>
        validateTakeawayEmbedding(results.first[0], {
          ...embeddings[0],
          embedding,
        }),
      /Invalid takeaway embedding/,
    );
  }
  assert.deepEqual(JSON.parse(await readFile(artifact("empty"), "utf8")), {
    embeddings: [],
  });
  const retry = exec();
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(await readFile(artifact("first"), "utf8"), first);
  assert.equal(exec().status, 0);
  assert.deepEqual(
    (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
    [results.first, results.last, results.last],
  );
  await assert.rejects(readFile(artifact("unlisted")), { code: "ENOENT" });
});

test("explicit classified mode embeds reviewed texts before result files exist", async (t) => {
  const { artifact, exec, result, run, trace } = await fixture(t);
  for (const id of ["first", "empty", "last"]) {
    await rm(result(id));
    await writeFile(
      join(run, id, "classified.json"),
      JSON.stringify({
        takeaways: id === "empty" ? [] : [{ text: id, evidence: "private" }],
      }),
    );
  }
  assert.notEqual(exec().status, 0); // No fallback to classified texts.
  assert.notEqual(exec("--no", "", ["--classified"]).status, 0);
  await assert.rejects(readFile(trace), { code: "ENOENT" });
  const classified = exec("--approve", "", ["--classified"]);
  assert.equal(classified.status, 0, classified.stderr);
  assert.equal(await readFile(trace, "utf8"), '["first"]\n["last"]\n');
  for (const id of ["first", "last"]) {
    const { embeddings } = JSON.parse(await readFile(artifact(id), "utf8"));
    validateTakeawayEmbedding(id, embeddings[0]);
  }
});

test("pins the hosted plan across all sessions, even if configuration changes", async (t) => {
  const { exec, trace, results } = await fixture(t);
  const embedded = exec("--approve", "", [], true);
  assert.equal(embedded.status, 0, embedded.stderr);
  assert.deepEqual(
    (await readFile(trace, "utf8")).trim().split("\n").map(JSON.parse),
    [results.first, results.last],
  );
});

test("preflight rejects invalid existing artifacts and symlink results before any request", async (t) => {
  const { artifact, exec, result, trace } = await fixture(t);
  await writeFile(artifact("last"), '{"embeddings":[]}');
  const invalid = exec();
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /Expected one embedding per takeaway/);
  assert.equal(await readFile(artifact("last"), "utf8"), '{"embeddings":[]}');
  await rm(artifact("last"));
  await rm(result("last"));
  await symlink(result("unlisted"), result("last"));
  const linked = exec();
  assert.notEqual(linked.status, 0);
  assert.match(linked.stderr, /Expected a regular file/);
  await assert.rejects(readFile(trace), { code: "ENOENT" });
});
