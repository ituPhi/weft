import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Connection, Database } from "@ladybugdb/core";
import "./fixtures/isolated-model-config.mjs";

const piId = "pi-fixture";
const nativeId = "ses_fixture";
const openId = `opencode-${nativeId}`;
const question = "Does the glossary need a link from the sidebar?";
const answer = "Yes. We added a glossary link to the sidebar.";
const privateText = "PRIVATE_RAW_SENTINEL";
const timestamp = (day) => `2026-04-0${day}T12:00:00.000Z`;

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), "weft-mixed-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const pi = join(base, "pi.jsonl");
  const open = join(base, "open.json");
  const manifestFile = join(base, "manifest.json");
  const run = join(base, "run");
  const dbPath = join(base, "mixed.lbdb");
  const log = join(base, "calls");
  const preload = join(base, "provider.mjs");
  const save = (path, value) => writeFile(path, JSON.stringify(value));
  const rows = [
    {
      type: "session",
      version: 3,
      id: piId,
      cwd: base,
      timestamp: timestamp(1),
    },
    {
      type: "message",
      id: "pi-context",
      parentId: null,
      timestamp: timestamp(1),
      message: {
        role: "user",
        content: "We are improving glossary navigation.",
      },
    },
    {
      type: "message",
      id: "pi-question",
      parentId: "pi-context",
      timestamp: timestamp(1),
      message: { role: "user", content: question },
    },
    {
      type: "message",
      id: "pi-unreviewed",
      parentId: "pi-question",
      timestamp: timestamp(1),
      message: { role: "user", content: privateText },
    },
  ];
  await writeFile(pi, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
  const time = { created: Date.parse(timestamp(2)) };
  const user = "msg_user";
  const assistant = "msg_assistant";
  const assistantTime = { created: time.created + 1000 };
  const part = (messageID, id, text, extra = {}) => ({
    id,
    messageID,
    sessionID: nativeId,
    type: "text",
    text,
    ...extra,
  });
  const exported = {
    info: {
      id: nativeId,
      slug: "fixture",
      projectID: "fixture",
      directory: base,
      version: "1.18.27",
      title: "Glossary follow-up",
      time: { ...time, updated: assistantTime.created },
    },
    messages: [
      {
        info: {
          id: user,
          role: "user",
          sessionID: nativeId,
          time,
          agent: "build",
          model: { providerID: "fake", modelID: "fake" },
          system: privateText,
        },
        parts: [
          part(
            user,
            "prt_context",
            "What did we decide about glossary navigation?",
          ),
          part(user, "prt_synthetic", privateText, { synthetic: true }),
        ],
      },
      {
        info: {
          id: assistant,
          role: "assistant",
          sessionID: nativeId,
          parentID: user,
          time: assistantTime,
          modelID: "fake",
          providerID: "fake",
          agent: "build",
          mode: "build",
          path: { cwd: base, root: base },
          cost: 0,
          tokens: {
            input: 0,
            output: 0,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
        },
        parts: [
          part(assistant, "prt_reasoning", privateText, {
            type: "reasoning",
            time: { start: assistantTime.created },
          }),
          part(assistant, "prt_answer", answer),
        ],
      },
    ],
  };
  await save(open, exported);
  await writeFile(
    preload,
    `
    import assert from 'node:assert/strict';
    import { appendFileSync } from 'node:fs';
    globalThis.fetch = async (url, options) => {
      const { model, input, questions } = JSON.parse(options.body);
      const stage = url === 'https://api.openai.com/v1/embeddings' ? 'embed' : !questions ? 'extract' : questions[0].name === 'relation' ? 'relate' : 'classify';
      appendFileSync(process.env.CALL_LOG, stage + '\\n');
      assert.ok(!options.body.includes(${JSON.stringify(privateText)}), 'raw private data in provider request');
      if (stage === 'embed') {
        assert.equal(model, 'text-embedding-3-small');
        assert.ok(Array.isArray(input));
        assert.equal(input.length, 1);
        assert.ok([${JSON.stringify(question)}, ${JSON.stringify(answer)}].includes(input[0]));
        return Response.json({ model, data: [{ index: 0, embedding: [1, ...Array(1535).fill(0)] }] });
      }
      const data = JSON.parse(input);
      if (stage === 'extract') {
        assert.equal(url, 'https://api.openai.com/v1/responses');
        assert.equal(model, 'gpt-6.1-sol');
        const evidence = data.find((block) => ['pi-question', 'prt_answer'].includes(block.id));
        assert.equal(evidence.text, evidence.id === 'pi-question' ? ${JSON.stringify(question)} : ${JSON.stringify(answer)});
        const text = JSON.stringify({ takeaways: [{ text: evidence.text, evidence: [evidence.id], entities: ['glossary'], openQuestions: [] }] });
        return Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text }] }] });
      }
      assert.equal(url, 'https://api.openai.com/v1/decisions');
      assert.equal(model, 'gpt-6-luna');
      if (stage === 'relate') {
        assert.deepEqual([data.A.evidence[0].id, data.B.evidence[0].id].sort(), ['pi-question', 'prt_answer']);
      }
      return Response.json({ answers: questions.map(({ name, choices }) => {
        const choice = name === 'direction' ? (data.A.evidence[0].id === 'prt_answer' ? 'a_to_b' : 'b_to_a') : name === 'relation' ? 'answers_open_question' : choices[0].value;
        return { name, type: 'choice', choice, confidence: 1, probabilities: choices.map(({ value }) => ({ value, probability: Number(value === choice) })) };
      }) });
    };
  `,
  );
  const invoke = (script, ...args) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL(`../scripts/${script}.mjs`, import.meta.url)),
        ...args,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          NODE_OPTIONS: `--import ${preload}`,
          OPENAI_API_KEY: "fake",
          CALL_LOG: log,
          WEFT_USAGE_LOG: "",
        },
      },
    );
  const sessions = [
    {
      sessionId: piId,
      path: pi,
      transcript: "pi.transcript.json",
      format: "pi-jsonl-v1",
      through: "pi-question",
    },
    {
      sessionId: openId,
      path: open,
      transcript: "open.transcript.json",
      format: "opencode-export-v1",
    },
  ];
  for (const { path, transcript, format } of sessions) {
    const prepared = invoke("prepare-transcript", "--format", format, path);
    assert.equal(prepared.status, 0, prepared.stderr);
    // Review retains only Pi's earlier prefix, not the later raw entry.
    const blocks = JSON.parse(prepared.stdout).filter(
      (block) => block.id !== "pi-unreviewed",
    );
    await save(join(base, transcript), blocks);
  }
  await save(manifestFile, { project: base, sessions });
  const backfill = () =>
    invoke("backfill-takeaways", manifestFile, run, "--approve");
  const load = () => invoke("import-session-graph", run, dbPath);
  return {
    base,
    dbPath,
    log,
    backfill,
    load,
    invalidate: () =>
      save(open, { ...exported, info: { ...exported.info, id: "ses_wrong" } }),
  };
}

test("reviewed Pi and OpenCode evidence uses one offline pipeline and graph", async (t) => {
  const { base, dbPath, log, backfill, load } = await fixture(t);
  for (const step of [backfill, load, load]) {
    const result = step();
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(
    await readFile(log, "utf8"),
    "extract\nextract\nclassify\nembed\nclassify\nembed\nrelate\n",
  );
  const db = new Database(dbPath, 0, true, true);
  const conn = new Connection(db);
  const query = async (sql) => {
    const result = await conn.query(sql);
    try {
      return await result.getAll();
    } finally {
      result.close();
    }
  };
  try {
    assert.deepEqual(
      await query(
        "MATCH (be:Entry)<-[:CITES]-(b:Takeaway)-[:ANSWERS]->(a:Takeaway)-[:CITES]->(ae:Entry) RETURN be.sessionId AS later, be.entryId AS answerId, be.text AS answer, ae.sessionId AS earlier, ae.entryId AS questionId, ae.text AS question",
      ),
      [
        {
          later: openId,
          answerId: "prt_answer",
          answer,
          earlier: piId,
          questionId: "pi-question",
          question,
        },
      ],
    );
    assert.deepEqual(
      await query(
        "MATCH (b:Entry)-[:PREVIOUS]->(a:Entry) RETURN b.entryId AS later, a.entryId AS earlier ORDER BY b.entryId",
      ),
      [
        { later: "pi-question", earlier: "pi-context" },
        { later: "prt_answer", earlier: "prt_context" },
      ],
    );
    const entries = await query(
      "MATCH (e:Entry) RETURN e.entryId AS id, e.text AS text, e.blocks AS blocks ORDER BY id",
    );
    assert.deepEqual(
      entries.map(({ id }) => id),
      ["pi-context", "pi-question", "prt_answer", "prt_context"],
    );
    assert.ok(!JSON.stringify(entries).includes(privateText));
  } finally {
    await conn.close();
    await db.close();
  }
  const review = join(base, "open.transcript.json");
  const blocks = JSON.parse(await readFile(review, "utf8"));
  blocks.find(({ id }) => id === "prt_answer").text = "a glossary link";
  await writeFile(review, JSON.stringify(blocks));
  const rejected = load();
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /digest|approved|changed|integrity/i);
});

test("a bad second source fails the batch before either provider is called", async (t) => {
  const { invalidate, backfill, log } = await fixture(t);
  await invalidate();
  const rejected = backfill();
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /invalid, foreign or duplicate message ID/i);
  await assert.rejects(readFile(log), { code: "ENOENT" });
});
