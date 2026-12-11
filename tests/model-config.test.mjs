import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  assertHostedOnly,
  readModelConfig,
  resolveModelPlan,
  showModelConfig,
} from "../lib/model-config.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "weft-config-"));
  t.mock.method(globalThis, "fetch", () =>
    assert.fail("configuration must not use the network"),
  );
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, "weft"));
  return join(dir, "weft", "config.json");
}

function local(endpoint = "http://127.0.0.1:11434/") {
  return {
    activeProfile: "local",
    profiles: {
      local: {
        provider: "ollama",
        endpoint,
        inference: { model: "qwen3:8b", contextTokens: 8192 },
        embeddings: { model: "nomic-embed-text" },
      },
    },
  };
}

test("absent config preserves the hosted defaults", (t) => {
  fixture(t);
  assert.deepEqual(resolveModelPlan(readModelConfig(), "process"), {
    provider: "openai",
    endpoint: "https://api.openai.com",
    inference: { extractModel: "gpt-6.1-sol", decisionModel: "gpt-6-luna" },
    embeddings: { model: "text-embedding-3-small" },
    profile: "hosted",
  });
  assert.doesNotThrow(() => assertHostedOnly("replay"));
});

test("XDG config selects an immutable local plan, shows only effective settings, and blocks hosted commands", (t) => {
  const path = fixture(t);
  const config = local();
  config.profiles.hosted = readModelConfig().profiles.hosted;
  writeFileSync(path, JSON.stringify(config));
  const plan = resolveModelPlan(readModelConfig(), "search");
  assert.deepEqual(plan, {
    ...config.profiles.local,
    endpoint: "http://127.0.0.1:11434",
    profile: "local",
  });
  assert.deepEqual(resolveModelPlan(config, "process"), plan);
  assert.deepEqual(JSON.parse(showModelConfig()), {
    configPath: path,
    source: "configured",
    ...plan,
  });
  assert.ok([plan, plan.inference, plan.embeddings].every(Object.isFrozen));
  assert.throws(
    () => assertHostedOnly("replay"),
    /replay requires an OpenAI profile/,
  );
  assert.throws(() => resolveModelPlan(config, "other"), /Unsupported/);
});

test("invalid on-disk configuration and dangling symlinks never fall back", (t) => {
  const path = fixture(t);
  writeFileSync(path, '{"secret":"hidden"');
  assert.throws(() => readModelConfig(), { message: /valid JSON/ });
  writeFileSync(path, JSON.stringify({ ...local(), activeProfile: "missing" }));
  assert.throws(() => showModelConfig(), /activeProfile/);
  rmSync(path);
  symlinkSync(`${path}.missing`, path);
  assert.throws(() => assertHostedOnly("replay"), /Cannot read/);
});

test("only loopback origins and local models are accepted for Ollama", () => {
  for (const endpoint of [
    "http://example.test",
    "http://localhost@example.test",
    "http://token@localhost",
    "http://localhost/api/..",
    "http://localhost/?secret=x",
    "http://localhost/#fragment",
    "file://localhost/",
    "http://localhost:65536",
  ]) {
    assert.throws(
      () => resolveModelPlan(local(endpoint), "process"),
      /loopback HTTP/,
    );
  }
  for (const endpoint of ["http://localhost:11434", "http://[::1]:11434"]) {
    assert.equal(
      resolveModelPlan(local(endpoint), "process").endpoint,
      endpoint,
    );
  }
  for (const value of [
    "gpt-oss:120b-cloud",
    "example:hosted",
    "https://example.test/model",
  ]) {
    const config = local();
    config.profiles.local.inference.model = value;
    assert.throws(() => resolveModelPlan(config, "process"), /inference.model/);
    config.profiles.local.inference.model = "local-model";
    config.profiles.local.embeddings.model = value;
    assert.throws(() => resolveModelPlan(config, "search"), /embeddings.model/);
  }
  const config = local();
  config.profiles.local.inference.contextTokens = 0;
  assert.throws(
    () => resolveModelPlan(config, "process"),
    /inference.contextTokens/,
  );
});

test("hosted embedding and endpoint overrides are rejected", (t) => {
  fixture(t);
  const config = structuredClone(readModelConfig());
  config.profiles.hosted.embeddings.model = "text-embedding-3-large";
  assert.throws(
    () => resolveModelPlan(config, "search"),
    /must be text-embedding-3-small/,
  );
  config.profiles.hosted.embeddings.model = "text-embedding-3-small";
  config.profiles.hosted.endpoint = "http://localhost:11434";
  assert.throws(() => resolveModelPlan(config, "process"), /cannot override/);
});
