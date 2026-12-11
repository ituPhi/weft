import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import "./fixtures/isolated-model-config.mjs";

const cli = fileURLToPath(
  new URL("../scripts/backfill-takeaways.mjs", import.meta.url),
);
const claim = {
  text: "A reviewed claim",
  evidence: ["turn"],
  entities: ["guide"],
  openQuestions: [],
};

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), "weft-backfill-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const manifestFile = join(base, "manifest.json");
  const run = join(base, "run");
  const log = join(base, "calls");
  const preload = join(base, "provider.mjs");
  const manifest = { project: base, sessions: [] };
  for (const [i, sessionId] of ["first", "second"].entries()) {
    const path = join(base, `${sessionId}.jsonl`);
    const transcript = `${sessionId}.transcript.json`;
    const timestamp = new Date(i * 1000).toISOString();
    manifest.sessions.push({ sessionId, path, transcript });
    await writeFile(
      path,
      [
        JSON.stringify({
          type: "session",
          version: 3,
          id: sessionId,
          cwd: base,
          timestamp,
        }),
        JSON.stringify({
          type: "message",
          id: "turn",
          parentId: null,
          timestamp,
          message: { role: "user", content: sessionId },
        }),
      ].join("\n"),
    );
    await writeFile(
      join(base, transcript),
      JSON.stringify([{ id: "turn", role: "user", text: sessionId }]),
    );
  }
  const saveManifest = () => writeFile(manifestFile, JSON.stringify(manifest));
  await saveManifest();
  await writeFile(
    preload,
    `
    import assert from 'node:assert/strict';
    import { appendFileSync, writeFileSync } from 'node:fs';
    globalThis.fetch = async (url, options) => {
      const { model, input, questions } = JSON.parse(options.body);
      const stage = url === 'https://api.openai.com/v1/embeddings' ? 'embed' : !questions ? 'extract' : questions[0].name === 'relation' ? 'relate' : 'classify';
      appendFileSync(process.env.CALL_LOG, stage + '\\n');
      if (stage === process.env.FAIL_STAGE) return new Response('{}', {status: 500});
      if (stage === 'embed') {
        assert.equal(model, 'text-embedding-3-small');
        assert.deepEqual(input, [${JSON.stringify(claim.text)}]);
        return Response.json({ model, data: [{ index: 0, embedding: [1, ...Array(1535).fill(0)] }] });
      }
      if (stage === 'extract') {
        assert.equal(url, 'https://api.openai.com/v1/responses');
        assert.equal(model, 'gpt-6.1-sol');
        assert.ok(['first', 'second'].includes(JSON.parse(input)[0].text));
        if (process.env.TAMPER_SNAPSHOT && JSON.parse(input)[0].text === 'first') {
          writeFileSync(process.env.TAMPER_SNAPSHOT, JSON.stringify([
            { id: 'turn', role: 'user', text: 'edited after approval' },
          ]));
        }
        const claim = ${JSON.stringify(claim)};
        if (process.env.INVALID_EVIDENCE === 'yes') claim.evidence = ['not-reviewed'];
        const text = JSON.stringify({ takeaways: [claim], summary: 'discard me' });
        return Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text }] }] });
      }
      assert.equal(url, 'https://api.openai.com/v1/decisions');
      assert.equal(model, 'gpt-6-luna');
      if (stage === 'classify') assert.equal(JSON.parse(input).takeaway, ${JSON.stringify(claim.text)});
      if (questions.some(({ name }) => name === 'direction')) {
        const { A, B } = JSON.parse(input);
        assert.equal(A.ref, 'first/takeaway-1');
        assert.equal(B.ref, 'second/takeaway-1');
      }
      const answers = questions.map(({ name, choices }) => ({
        name, type: 'choice', choice: name === 'direction' ? 'a_to_b' : choices[0].value,
        probabilities: choices.map(({ value }, i) => ({ value, probability: i === 0 ? 0.8 : 0.2 / (choices.length - 1) })),
      }));
      return Response.json({ answers });
    };
  `,
  );
  const invoke = (args = [manifestFile, run, "--approve"], env = {}) =>
    spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_OPTIONS: `--import ${preload}`,
        OPENAI_API_KEY: "fake",
        CALL_LOG: log,
        WEFT_USAGE_LOG: "",
        ...env,
      },
    });
  const calls = () =>
    readFile(log, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
  return { base, manifest, manifestFile, saveManifest, run, invoke, calls };
}

test("cross-import nomination stays local until the evidence packet is approved", async (t) => {
  const f = await fixture(t);
  const [first, second] = f.manifest.sessions;
  const db = join(f.base, "scratch.lbdb");
  const next = join(f.base, "next");
  function script(name, args) {
    return spawnSync(process.execPath, [`scripts/${name}.mjs`, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_OPTIONS: `--import ${join(f.base, "provider.mjs")}`,
        OPENAI_API_KEY: "fake",
        CALL_LOG: join(f.base, "calls"),
        WEFT_USAGE_LOG: "",
      },
    });
  }
  const ok = (result) => assert.equal(result.status, 0, result.stderr);
  f.manifest.sessions = [first];
  await f.saveManifest();
  ok(f.invoke());
  ok(script("import-session-graph", [f.run, db]));
  f.manifest.sessions = [second];
  await f.saveManifest();
  ok(f.invoke([f.manifestFile, next, "--approve", "--link-against", db]));
  await readFile(join(next, "cross-link-candidates.json"));
  assert.doesNotMatch(await f.calls(), /relate/);
  assert.notEqual(script("import-session-graph", [next, db]).status, 0);
  ok(script("judge-cross-links", [next, "--approve"]));
  const { checks } = JSON.parse(
    await readFile(join(next, "cross-links.json"), "utf8"),
  );
  assert.equal(checks.length, 1);
  assert.equal(checks[0].fromId, "second/takeaway-1");
  assert.equal(checks[0].toId, "first/takeaway-1");
  assert.match(await f.calls(), /relate\n$/);
  ok(script("import-session-graph", [next, db]));
});

test("backfill extracts with Sol first, classifies, and judges without consolidation", async (t) => {
  const { run, invoke, calls } = await fixture(t);
  const result = invoke();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    await calls(),
    "extract\nextract\nclassify\nembed\nclassify\nembed\nrelate\n",
  );
  for (const id of ["first", "second"]) {
    const json = (name) =>
      readFile(join(run, id, name), "utf8").then(JSON.parse);
    assert.deepEqual(await json("takeaways.json"), { takeaways: [claim] });
    const classified = await json("classified.json");
    assert.deepEqual(await json("result.json"), classified);
    assert.deepEqual(Object.keys(classified), ["takeaways"]);
    assert.equal(classified.takeaways[0].scores.fact, 0.8);
    assert.deepEqual(await json("embeddings.json"), {
      embeddings: [
        {
          embedding: [1, ...Array(1535).fill(0)],
          embeddingModel: "text-embedding-3-small",
          embeddingTextHash: createHash("sha256")
            .update(claim.text, "utf8")
            .digest("hex"),
        },
      ],
    });
  }
  const { edges, nominations } = JSON.parse(
    await readFile(join(run, "relationships.json"), "utf8"),
  );
  assert.deepEqual(nominations, [
    { from: "first/takeaway-1", to: "second/takeaway-1", similarity: 1 },
    { from: "second/takeaway-1", to: "first/takeaway-1", similarity: 1 },
  ]);
  assert.deepEqual(
    edges.map(({ from, relation, to }) => ({ from, relation, to })),
    [
      {
        from: "first/takeaway-1",
        relation: "adds_detail",
        to: "second/takeaway-1",
      },
    ],
  );
  assert.equal(edges[0].probabilities.adds_detail, 0.8);
  assert.match(invoke().stderr, /EEXIST/);
  assert.equal(
    await calls(),
    "extract\nextract\nclassify\nembed\nclassify\nembed\nrelate\n",
  );
});

test("backfill rejects unapproved input and unsafe paths before model calls", async (t) => {
  const { base, manifest, manifestFile, saveManifest, run, invoke, calls } =
    await fixture(t);
  assert.match(invoke([manifestFile, run]).stderr, /--approve/);
  assert.match(
    invoke([manifestFile, `${base}/../run`, "--approve"]).stderr,
    /traversal/,
  );
  assert.match(
    invoke([manifestFile, join(tmpdir(), "outside-weft"), "--approve"]).stderr,
    /directly/,
  );
  const second = manifest.sessions[1];
  second.sessionId = "../escape";
  await saveManifest();
  assert.match(invoke().stderr, /session ID/);
  second.sessionId = "second";
  second.transcript = "../escape.transcript.json";
  await saveManifest();
  assert.match(invoke().stderr, /transcript path/);
  second.transcript = "alias.transcript.json";
  await symlink("second.transcript.json", join(base, second.transcript));
  await saveManifest();
  assert.match(invoke().stderr, /regular reviewed transcript/);
  assert.equal(await calls(), "");
});

test("backfill rejects snapshots changed after approval before sending them", async (t) => {
  for (const [session, stage, expectedCalls] of [
    ["second", "extract", "extract\n"],
    ["first", "classify", "extract\nextract\n"],
  ]) {
    const { run, invoke, calls } = await fixture(t);
    const snapshot = join(run, session, "approved.transcript.json");
    const result = invoke(undefined, { TAMPER_SNAPSHOT: snapshot });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      new RegExp(
        `${stage} failed for ${session}:.*snapshot digest mismatch`,
        "s",
      ),
    );
    assert.match(await readFile(snapshot, "utf8"), /edited after approval/);
    assert.equal(await calls(), expectedCalls);
  }
});

test("a changed review lock stops within-batch judging", async (t) => {
  const { run, invoke, calls } = await fixture(t);
  const result = invoke(undefined, {
    TAMPER_SNAPSHOT: join(run, "review-lock.json"),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Approved review changed/);
  assert.doesNotMatch(await calls(), /relate/);
  await assert.rejects(readFile(join(run, "relationships.json")), {
    code: "ENOENT",
  });
});

test("backfill stops at invalid Sol evidence or a failed classifier", async (t) => {
  const { base, manifestFile, invoke, calls } = await fixture(t);
  assert.match(
    invoke(undefined, { INVALID_EVIDENCE: "yes" }).stderr,
    /missing reviewed evidence/,
  );
  assert.equal(await calls(), "extract\n");
  const secondRun = join(base, "second-run");
  assert.match(
    invoke([manifestFile, secondRun, "--approve"], { FAIL_STAGE: "classify" })
      .stderr,
    /classify failed for first/,
  );
  assert.equal(await calls(), "extract\nextract\nextract\nclassify\n");
  await assert.rejects(readFile(join(secondRun, "relationships.json")), {
    code: "ENOENT",
  });
});
