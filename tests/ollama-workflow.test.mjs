import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const endpoint = "http://127.0.0.1:11434";
const inference = { model: "qwen3:8b", contextTokens: 8192 };
const embeddings = { model: "embeddinggemma" };
const query = "Where did the team put the terminology index?";
const unreviewed = "UNREVIEWED_RAW_ENTRY";
// The answer sorts before the question by session ID, opposite to chronology.
const turns = [
  {
    sessionId: "z-question",
    entryId: "question",
    date: "2026-01-01T12:00:00.000Z",
    role: "user",
    text: "Where should we put the glossary link?",
  },
  {
    sessionId: "a-answer",
    entryId: "answer",
    date: "2026-01-02T12:00:00.000Z",
    role: "assistant",
    text: "We added the glossary link to the sidebar.",
  },
];

// Serialized into a Node preload shared by every child; fetch never reaches the network.
function mockOllama(assert, log, fixture) {
  const { endpoint, inference, embeddings, query, unreviewed, turns } = fixture;
  const [question, answer] = turns;
  const embeddingTag = `${embeddings.model}:latest`;
  const vectors = new Map([
    [question.text, [0, 1, 0]],
    [answer.text, [1, 0, 0]],
    [query, [1, 0, 0]],
  ]);
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.origin !== endpoint) {
      log(`blocked ${url.origin}`);
      throw new Error(`Unexpected non-Ollama request: ${url.origin}`);
    }
    assert.equal(process.env.OPENAI_API_KEY, undefined);
    assert.equal(new Headers(options.headers).has("authorization"), false);
    assert.ok(!options.body?.includes(unreviewed));
    const body = options.body && JSON.parse(options.body);
    switch (url.pathname) {
      case "/api/tags":
        return Response.json({
          models: [
            { name: inference.model, digest: "a".repeat(64) },
            {
              name: embeddingTag,
              digest: (process.env.MOCK_CHANGED_DIGEST ? "c" : "b").repeat(64),
            },
          ],
        });
      case "/api/show":
        assert.ok([inference.model, embeddingTag].includes(body.model));
        return Response.json({
          model_info: { "general.architecture": "fixture" },
        });
      case "/api/embed":
        assert.equal(body.model, embeddingTag);
        assert.equal(body.truncate, false);
        assert.ok(Array.isArray(body.input) && body.input.length);
        if (process.env.MOCK_EMBED_FAILURE) {
          log("rejected embedding");
          return new Response("", { status: 500 });
        }
        return Response.json({
          model: embeddingTag,
          embeddings: body.input.map((text) => {
            assert.ok(vectors.has(text), `Unexpected embedding input: ${text}`);
            log(text === query ? "search embedding" : `embed ${text}`);
            return vectors.get(text);
          }),
        });
      case "/api/chat": {
        assert.equal(body.model, inference.model);
        assert.equal(body.options.num_ctx, inference.contextTokens);
        const input = JSON.parse(
          body.messages.find(({ role }) => role === "user").content,
        );
        const checkEvidence = (evidence, turn) => {
          assert.deepEqual(
            evidence.map(({ id, text }) => ({ id, text })),
            [{ id: turn.entryId, text: turn.text }],
          );
        };
        let output;
        if (Array.isArray(input)) {
          const turn = turns.find(({ entryId }) =>
            input.some(({ id }) => id === entryId),
          );
          assert.ok(turn);
          checkEvidence(input, turn);
          log(`extract ${turn.entryId}`);
          output = {
            takeaways: [
              {
                text: turn.text,
                evidence: [turn.entryId],
                entities: ["glossary"],
                openQuestions: turn === question ? [question.text] : [],
              },
            ],
          };
        } else if (input.A && input.B) {
          const answerFirst = input.A.text === answer.text;
          checkEvidence(input.A.evidence, answerFirst ? answer : question);
          checkEvidence(input.B.evidence, answerFirst ? question : answer);
          log("judge relationship");
          output = {
            relation: "answers_open_question",
            direction: answerFirst ? "a_to_b" : "b_to_a",
          };
        } else {
          const turn = turns.find(({ text }) => text === input.takeaway);
          assert.ok(turn);
          checkEvidence(input.evidence, turn);
          log(`classify ${turn.entryId}`);
          output = { labels: [], scope: "project" };
        }
        return Response.json({
          model: inference.model,
          done: true,
          done_reason: "stop",
          prompt_eval_count: 100,
          eval_count: 20,
          message: { role: "assistant", content: JSON.stringify(output) },
        });
      }
      default:
        throw new Error(`Unexpected Ollama request: ${url.pathname}`);
    }
  };
}

test("Ollama backfill, import and memory queries work offline with no API key", async (t) => {
  const project = await mkdtemp(join(tmpdir(), "weft-ollama-'review'-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const db = join(project, "scratch.lbdb");
  const config = join(project, "config");
  const preload = join(project, "provider.mjs");
  const log = join(project, "calls.log");
  const manifest = join(project, "manifest.json");
  const run = join(project, "run");
  const json = (path, value) => writeFile(path, JSON.stringify(value));
  await mkdir(join(config, "weft"), { recursive: true });
  await json(join(config, "weft", "config.json"), {
    activeProfile: "local",
    profiles: {
      local: { provider: "ollama", endpoint, inference, embeddings },
    },
  });
  await writeFile(
    preload,
    `
    import assert from 'node:assert/strict';
    import { appendFileSync } from 'node:fs';
    (${mockOllama.toString()})(assert, (event) => appendFileSync(${JSON.stringify(log)}, event + '\\n'),
      ${JSON.stringify({ endpoint, inference, embeddings, query, unreviewed, turns })});
  `,
  );
  const runCommand = (executable, args, extraEnv) => {
    const env = {
      ...process.env,
      NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
      XDG_CONFIG_HOME: config,
      WEFT_DB_PATH: db,
      WEFT_PROJECT: project,
      WEFT_SEMANTIC_SEARCH: "1",
      WEFT_USAGE_LOG: "",
      MOCK_CHANGED_DIGEST: "",
      MOCK_EMBED_FAILURE: "",
      ...extraEnv,
    };
    delete env.OPENAI_API_KEY;
    const result = spawnSync(executable, args, {
      cwd: repo,
      env,
      encoding: "utf8",
    });
    assert.ifError(result.error);
    return result;
  };
  const invoke = (args, extraEnv = {}) => {
    const result = runCommand(process.execPath, args, extraEnv);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    return result.stdout;
  };
  const sessions = [];
  for (const { sessionId, entryId, date, role, text } of turns) {
    const path = join(project, `${sessionId}.jsonl`);
    const transcript = `${sessionId}.transcript.json`;
    const entries = [
      {
        type: "session",
        version: 3,
        id: sessionId,
        cwd: project,
        timestamp: date,
      },
      {
        type: "message",
        id: entryId,
        parentId: null,
        timestamp: date,
        message: { role, content: text },
      },
      {
        type: "message",
        id: "raw-only",
        parentId: entryId,
        timestamp: date,
        message: { role: "user", content: unreviewed },
      },
    ];
    await writeFile(
      path,
      `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
    );
    const prepared = JSON.parse(
      invoke([
        "scripts/prepare-transcript.mjs",
        "--format",
        "pi-jsonl-v1",
        path,
      ]),
    );
    await json(
      join(project, transcript),
      prepared.filter(({ id }) => id === entryId),
    );
    sessions.push({
      sessionId,
      path,
      transcript,
      format: "pi-jsonl-v1",
      through: entryId,
    });
  }
  await json(manifest, { project, sessions });
  invoke([
    "scripts/backfill-takeaways.mjs",
    manifest,
    run,
    "--approve",
    "--local-only",
  ]);
  await assert.rejects(access(db), { code: "ENOENT" });
  invoke(["scripts/import-session-graph.mjs", run, db]);

  const readMemory = (script, env) =>
    JSON.parse(
      invoke(
        [
          "--input-type=module",
          "--eval",
          `
    import { runMemoryQuery } from './lib/memory-query.mjs';
    const call = (args) => runMemoryQuery(args, process.env.WEFT_PROJECT);
    const search = await call({ query: ${JSON.stringify(query)} });
    ${script}
  `,
        ],
        env,
      ),
    );
  const { search, evidence, links } = readMemory(`
    const evidence = await call({ evidenceFor: search.hits.map(({ takeawayId }) => takeawayId) });
    const links = await call({ cypher: 'MATCH (a:Takeaway)-[:ANSWERS]->(q:Takeaway) RETURN a.id AS answer, q.id AS question' });
    console.log(JSON.stringify({ search, evidence, links }));
  `);
  assert.equal(search.indexed, 2);
  assert.equal(search.total, 2);
  assert.deepEqual(
    search.hits.map(({ sessionId, text, similarity }) => ({
      sessionId,
      text,
      similarity,
    })),
    turns.toReversed().map(({ sessionId, text }, index) => ({
      sessionId,
      text,
      similarity: 1 - index,
    })),
  );
  const [answer, question] = search.hits;
  assert.equal(evidence.truncated, false);
  assert.deepEqual(
    evidence.rows.toSorted((a, b) => a.entryId.localeCompare(b.entryId)),
    turns.toReversed().map(({ sessionId, entryId, role, text }, index) => ({
      takeawayId: search.hits[index].takeawayId,
      sessionId,
      entryId,
      role,
      excerpt: text,
      excerptTruncated: false,
    })),
  );
  assert.deepEqual(links.rows, [
    { answer: answer.takeawayId, question: question.takeawayId },
  ]);

  // A changed digest for the same tag must not search the old embedding space.
  assert.deepEqual(
    readMemory("console.log(JSON.stringify(search));", {
      MOCK_CHANGED_DIGEST: "1",
    }),
    { hits: [], indexed: 0, total: 2 },
  );
  assert.deepEqual(
    (await readFile(log, "utf8")).trim().split("\n").sort(),
    [
      ...turns.flatMap(({ entryId, text }) => [
        `extract ${entryId}`,
        `classify ${entryId}`,
        `embed ${text}`,
      ]),
      "judge relationship",
      "search embedding",
    ].sort(),
  );

  await writeFile(log, "");
  const partial = join(project, "partial");
  const failed = runCommand(
    process.execPath,
    [
      "scripts/backfill-takeaways.mjs",
      manifest,
      partial,
      "--approve",
      "--local-only",
    ],
    { MOCK_EMBED_FAILURE: "1" },
  );
  assert.equal(failed.status, 1);
  assert.ok(failed.stderr.includes(`Partial run kept at: ${partial}\n`));
  const fresh = failed.stderr.trimEnd().split("\n").at(-1);
  assert.match(fresh, /'--approve' '--local-only'$/);
  const before = await readFile(join(partial, "review-lock.json"), "utf8");
  await assert.rejects(access(join(partial, "relationships.json")), {
    code: "ENOENT",
  });
  const attempts = await readFile(log, "utf8");
  assert.equal(attempts.match(/rejected embedding/g)?.length, 1);
  const emptyConfig = join(project, "no-config");
  const hosted = runCommand("/bin/sh", ["-c", fresh], {
    XDG_CONFIG_HOME: emptyConfig,
  });
  assert.equal(hosted.status, 1);
  assert.match(
    hosted.stderr,
    /Local-only approval requires an active Ollama profile/,
  );
  assert.equal(await readFile(log, "utf8"), attempts);
  const success = runCommand("/bin/sh", ["-c", fresh], {});
  assert.equal(success.status, 0, success.stderr);
  assert.ok(!success.stdout.includes(partial));
  assert.equal(
    await readFile(join(partial, "review-lock.json"), "utf8"),
    before,
  );
});
