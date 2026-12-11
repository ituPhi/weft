import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("local-only CLI approval cannot use the hosted default", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-missing-config-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const result = spawnSync(
    process.execPath,
    ["scripts/weft.mjs", "process", dir, "--approve", "--local-only"],
    { encoding: "utf8", env: { ...process.env, XDG_CONFIG_HOME: dir } },
  );
  assert.notEqual(result.status, 0);
  assert.match(
    result.stderr,
    /Local-only approval requires an active Ollama profile/,
  );
});

test("intake executes the local plan shown before approval, even if the active profile changes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-destination-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configDir = join(dir, "weft");
  await mkdir(configDir);
  const configPath = join(configDir, "config.json");
  await writeFile(
    configPath,
    JSON.stringify({
      activeProfile: "local",
      profiles: {
        local: {
          provider: "ollama",
          endpoint: "http://127.0.0.1:11434",
          inference: { model: "qwen3:8b", contextTokens: 8192 },
          embeddings: { model: "embeddinggemma" },
        },
      },
    }),
  );
  const source = join(dir, "demo.jsonl");
  const timestamp = "2026-01-01T00:00:00Z";
  await writeFile(
    source,
    [
      { type: "session", version: 3, id: "demo", cwd: dir, timestamp },
      {
        type: "message",
        id: "entry",
        parentId: null,
        timestamp,
        message: { role: "user", content: "Synthetic evidence." },
      },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n"),
  );
  await writeFile(
    join(dir, "demo.transcript.json"),
    JSON.stringify([
      { id: "entry", role: "user", text: "Synthetic evidence." },
    ]),
  );
  await writeFile(
    join(dir, "manifest.json"),
    JSON.stringify({
      project: dir,
      sessions: [
        { sessionId: "demo", path: source, transcript: "demo.transcript.json" },
      ],
    }),
  );
  await writeFile(
    join(dir, "fzf"),
    `#!/bin/sh\ncat >/dev/null\ncase "$*" in\n  *'Esc leaves without processing'*) echo 'Finish review and choose whether to process';;\n  *'127.0.0.1:11434'*) rm "$TEST_CONFIG"; echo 'Approve and process this batch';;\n  *) exit 70;;\nesac\n`,
    { mode: 0o700 },
  );
  const preload = join(dir, "fetch.mjs");
  await writeFile(
    preload,
    `import { appendFileSync } from 'node:fs'; globalThis.fetch = async (url) => { appendFileSync(process.env.TEST_LOG, String(url) + '\\n'); return new Response('{}',{status:503}); };`,
  );
  const log = join(dir, "calls");
  const result = spawnSync(
    process.execPath,
    ["--import", preload, "scripts/weft.mjs", "intake", "--resume", dir],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        XDG_CONFIG_HOME: dir,
        PATH: `${dir}:${process.env.PATH}`,
        OPENAI_API_KEY: "test-never-send",
        TEST_CONFIG: configPath,
        TEST_LOG: log,
      },
    },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Ollama tags returned HTTP 503/);
  const calls = (await readFile(log, "utf8")).trim().split("\n");
  assert.ok(
    calls.every((url) => new URL(url).origin === "http://127.0.0.1:11434"),
    JSON.stringify(calls),
  );
  await assert.rejects(readFile(configPath), { code: "ENOENT" });
});
