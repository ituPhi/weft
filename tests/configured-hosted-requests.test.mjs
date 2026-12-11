import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { approvedInputDigest } from "../lib/approved-input.mjs";

const claim = {
  text: "A reviewed claim",
  evidence: ["turn"],
  entities: [],
  openQuestions: [],
};

const preload = `data:text/javascript,${encodeURIComponent(`
  import { appendFileSync } from 'node:fs';
  globalThis.fetch = async (url, { body }) => {
    const { model, questions } = JSON.parse(body);
    appendFileSync(process.env.REQUEST_LOG, JSON.stringify([url, model]) + '\\n');
    if (!questions) {
      const text = JSON.stringify({ takeaways: [${JSON.stringify(claim)}] });
      return Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text }] }] });
    }
    return Response.json({ answers: questions.map(({ name, choices }) => ({
      name, type: 'choice', choice: choices[0].value,
      probabilities: choices.map(({ value }, i) => ({ value, probability: i === 0 ? 1 : 0 })),
    })) });
  };
`)}`;

test("standalone hosted requests and pinned processing stages send configured model names", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-configured-hosted-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = join(dir, "weft", "config.json");
  const run = join(dir, "run");
  const sessionDir = join(run, "later");
  const transcript = join(sessionDir, "reviewed.transcript.json");
  const classified = join(sessionDir, "classified.json");
  const requestLog = join(dir, "requests.jsonl");
  const input = JSON.stringify([
    { id: "turn", role: "user", text: "Evidence" },
  ]);
  const extractModel = "custom-writer-1";
  const decisionModel = "custom-judge-2";
  const evidence = (timestamp) => [
    { entryId: "turn", role: "user", text: "Evidence", timestamp },
  ];
  await mkdir(join(dir, "weft"));
  await mkdir(sessionDir, { recursive: true });
  await Promise.all([
    writeFile(
      config,
      JSON.stringify({
        activeProfile: "custom",
        profiles: {
          custom: {
            provider: "openai",
            inference: { extractModel, decisionModel },
            embeddings: { model: "text-embedding-3-small" },
          },
        },
      }),
    ),
    writeFile(transcript, input),
    writeFile(classified, JSON.stringify({ takeaways: [claim] })),
    writeFile(join(run, "relationships.json"), '{"edges":[]}'),
    writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({
        project: dir,
        sessions: [{ sessionId: "later" }],
      }),
    ),
    writeFile(
      join(run, "cross-link-candidates.json"),
      JSON.stringify({
        project: dir,
        candidates: [
          {
            fromId: "later/takeaway-1",
            toId: "earlier/takeaway-1",
            fromText: claim.text,
            toText: claim.text,
            fromEvidence: evidence("2026-01-02T00:00:00Z"),
            toEvidence: evidence("2026-01-01T00:00:00Z"),
          },
        ],
      }),
    ),
  ]);
  const node = (...args) =>
    execFileSync(process.execPath, ["--import", preload, ...args], {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      env: {
        ...process.env,
        XDG_CONFIG_HOME: dir,
        OPENAI_API_KEY: "mock",
        REQUEST_LOG: requestLog,
        WEFT_APPROVED_INPUT_SHA256: approvedInputDigest(input),
        WEFT_USAGE_LOG: "",
      },
    });
  node("scripts/extract-takeaways.mjs", transcript);
  node("scripts/classify-takeaways.mjs", classified, transcript);
  node("scripts/consolidate-takeaways.mjs", run, "later");
  node("scripts/judge-cross-links.mjs", run, "--approve");
  node(
    "--input-type=module",
    "-e",
    `
    import { writeFileSync } from 'node:fs';
    import { readModelConfig, resolveModelPlan } from './lib/model-config.mjs';
    import { extractTakeaways } from './lib/pipeline/extract.mjs';
    import { classifyTakeaways } from './lib/pipeline/classify.mjs';
    import { judgeSemanticPair } from './lib/judge-takeaway-relation.mjs';
    const plan = resolveModelPlan(readModelConfig(), 'process');
    writeFileSync(${JSON.stringify(config)}, 'invalid after approval');
    const input = ${JSON.stringify(input)};
    const { takeaways } = await extractTakeaways(input, plan);
    await classifyTakeaways(takeaways, JSON.parse(input), plan);
    await judgeSemanticPair({}, {}, plan);
  `,
  );
  const responses = ["https://api.openai.com/v1/responses", extractModel];
  const decisions = ["https://api.openai.com/v1/decisions", decisionModel];
  assert.deepEqual(
    (await readFile(requestLog, "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line)),
    [
      responses,
      decisions,
      responses,
      decisions,
      responses,
      decisions,
      decisions,
    ],
  );
});
