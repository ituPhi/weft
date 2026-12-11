import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFile,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { approvedInputDigest } from "../lib/approved-input.mjs";
import { classifyTakeaways } from "../lib/pipeline/classify.mjs";
import { extractTakeaways } from "../lib/pipeline/extract.mjs";
import "./fixtures/isolated-model-config.mjs";

const preload = `data:text/javascript,${encodeURIComponent(`
  import { appendFile } from 'node:fs/promises';
  (${installMock})(appendFile);
`)}`;

function installMock(append) {
  globalThis.fetch = async (url, { body, method, headers, signal }) => {
    const request = JSON.parse(body);
    await append(
      process.env.MOCK_REQUESTS,
      `${JSON.stringify({ url, method, headers, request, hasSignal: signal instanceof AbortSignal })}\n`,
    );
    if (url === "https://api.openai.com/v1/responses") {
      return Response.json({
        status: "completed",
        id: "extract-id",
        usage: { input_tokens: 10 },
        output: [
          {
            content: [
              { type: "output_text", text: process.env.MOCK_EXTRACTION },
            ],
          },
        ],
      });
    }
    if (url !== "https://api.openai.com/v1/decisions")
      throw new Error(`Unexpected URL: ${url}`);
    return Response.json({
      model: "resolved-model",
      id: "classify-id",
      usage: { input_tokens: 5 },
      answers: request.questions.map(({ name }) => ({
        name,
        type: "choice",
        ...(name === "scope"
          ? { choice: "project" }
          : {
              choice: "no",
              confidence: 0.8,
              probabilities: [{ value: "yes", probability: 0.2 }],
            }),
      })),
    });
  };
}

test("model stages and standalone commands agree on wire requests, output and usage", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-model-stages-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const transcript = [
    { id: "1", text: "Uncited" },
    { id: "2", text: "Evidence" },
  ];
  const input = JSON.stringify(transcript);
  const extracted = {
    takeaways: [
      {
        text: "A fact",
        evidence: ["2"],
        entities: ["project"],
        openQuestions: [],
      },
    ],
    extra: "preserved during extraction",
  };
  const transcriptFile = join(dir, "reviewed.transcript.json");
  const takeawaysFile = join(dir, "takeaways.json");
  await writeFile(transcriptFile, input);
  const env = {
    OPENAI_API_KEY: "mock-key",
    MOCK_EXTRACTION: JSON.stringify(extracted),
    WEFT_APPROVED_INPUT_SHA256: approvedInputDigest(input),
  };
  for (const name of [...Object.keys(env), "WEFT_USAGE_LOG", "MOCK_REQUESTS"]) {
    const value = process.env[name];
    t.after(() => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  }
  const fetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = fetch;
  });
  Object.assign(process.env, env, {
    WEFT_USAGE_LOG: join(dir, "stage-usage"),
    MOCK_REQUESTS: join(dir, "stage-requests"),
  });
  installMock(appendFile);
  assert.deepEqual(await extractTakeaways(input), extracted);
  const legacy = { text: "Older takeaway", evidence: ["2"] };
  const takeaways = [...extracted.takeaways, legacy];
  const { takeaways: classified, debug } = await classifyTakeaways(
    takeaways,
    transcript,
  );
  await assert.rejects(
    classifyTakeaways([{ ...legacy, evidence: ["absent"] }], transcript),
    /Missing cited evidence/,
  );
  const scores = { event: 0.2, fact: 0.2, howTo: 0.2, preference: 0.2 };
  assert.deepEqual(
    classified,
    takeaways.map((item) => ({ ...item, scores, scope: "project" })),
  );
  assert.equal(debug.model, "gpt-6-luna");
  assert.equal(debug.results.length, 2);

  const cli = (script, ...args) =>
    execFileSync(
      process.execPath,
      ["--import", preload, `scripts/${script}.mjs`, ...args],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          WEFT_USAGE_LOG: join(dir, "cli-usage"),
          MOCK_REQUESTS: join(dir, "cli-requests"),
        },
      },
    );
  assert.equal(
    cli("extract-takeaways", transcriptFile),
    `${JSON.stringify(extracted, null, 2)}\n`,
  );
  await writeFile(takeawaysFile, JSON.stringify({ takeaways }));
  assert.equal(
    cli("classify-takeaways", takeawaysFile, transcriptFile),
    `${JSON.stringify({ takeaways: classified }, null, 2)}\n`,
  );
  const debugFile = `${takeawaysFile}.debug.json`;
  assert.equal(
    await readFile(debugFile, "utf8"),
    JSON.stringify(debug, null, 2),
  );
  assert.equal((await stat(debugFile)).mode & 0o777, 0o600);

  for (const name of ["requests", "usage"]) {
    assert.equal(
      await readFile(join(dir, `cli-${name}`), "utf8"),
      await readFile(join(dir, `stage-${name}`), "utf8"),
    );
  }
  const jsonLines = async (name) =>
    (await readFile(join(dir, name), "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
  const [extraction, ...decisions] = await jsonLines("stage-requests");
  for (const { method, headers, hasSignal } of [extraction, ...decisions]) {
    assert.equal(method, "POST");
    assert.deepEqual(headers, {
      authorization: "Bearer mock-key",
      "content-type": "application/json",
    });
    assert.equal(hasSignal, true);
  }
  assert.equal(extraction.request.input, input);
  assert.equal(extraction.request.model, "gpt-6.1-sol");
  assert.equal(extraction.request.store, false);
  assert.match(extraction.request.instructions, /takeaway/i);
  assert.equal(decisions.length, 2);
  for (const [i, { request }] of decisions.entries()) {
    assert.equal(request.model, "gpt-6-luna");
    assert.deepEqual(JSON.parse(request.input), {
      takeaway: takeaways[i].text,
      evidence: [transcript[1]],
    });
    assert.deepEqual(
      request.questions.map(({ name }) => name),
      [...Object.keys(scores), "scope"],
    );
  }
  const extractUsage = {
    stage: "extract",
    model: "gpt-6.1-sol",
    id: "extract-id",
    usage: { input_tokens: 10 },
  };
  const classifyUsage = {
    stage: "classify",
    model: "resolved-model",
    id: "classify-id",
    usage: { input_tokens: 5 },
  };
  assert.deepEqual(await jsonLines("stage-usage"), [
    extractUsage,
    classifyUsage,
    classifyUsage,
  ]);
});
