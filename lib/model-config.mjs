import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const hostedEndpoint = "https://api.openai.com";
// Also identifies legacy stored vectors. Changing this requires a storage migration.
export const hostedEmbedding = "text-embedding-3-small";
export const hostedInferenceDefaults = Object.freeze({
  extractModel: "gpt-6.1-sol",
  decisionModel: "gpt-6-luna",
});
const defaults = Object.freeze({
  activeProfile: "hosted",
  profiles: Object.freeze({
    hosted: Object.freeze({
      provider: "openai",
      inference: hostedInferenceDefaults,
      embeddings: Object.freeze({ model: hostedEmbedding }),
    }),
  }),
});

function invalid(field, expected) {
  throw new Error(`Invalid Weft model configuration: ${field} ${expected}.`);
}

function object(value, field, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    invalid(field, "must be an object");
  if (keys && Object.keys(value).some((key) => !keys.includes(key))) {
    invalid(field, "contains an unsupported setting");
  }
}

function model(value, field, local = false) {
  if (
    typeof value !== "string" ||
    !/^[\w.-]+(?:\/[\w.-]+)*(?::[\w.-]+)?$/.test(value)
  ) {
    invalid(field, "must be a model ID");
  }
  if (local && /(?:^|[/:._-])(?:cloud|hosted)(?:$|[/:._-])/i.test(value)) {
    invalid(field, "must name a local Ollama model");
  }
  return value;
}

function loopbackOrigin(value) {
  // Validate the spelling before URL normalization can erase paths or credentials.
  if (
    typeof value === "string" &&
    /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i.test(value)
  ) {
    const url = URL.parse(value);
    if (url) return url.origin;
  }
  invalid(
    "endpoint",
    "must be a loopback HTTP(S) origin (localhost, 127.0.0.1, or [::1])",
  );
}

function profilePlan(value, profile) {
  object(value, "profile", ["provider", "endpoint", "inference", "embeddings"]);
  const { provider, inference, embeddings } = value;
  if (provider !== "openai" && provider !== "ollama")
    invalid("provider", "must be openai or ollama");
  const local = provider === "ollama";
  const endpoint = local ? loopbackOrigin(value.endpoint) : hostedEndpoint;
  if (
    !local &&
    Object.hasOwn(value, "endpoint") &&
    value.endpoint !== hostedEndpoint
  ) {
    invalid("endpoint", "cannot override the OpenAI origin");
  }
  object(embeddings, "embeddings", ["model"]);
  const embeddingModel = model(embeddings.model, "embeddings.model", local);
  if (!local && embeddingModel !== hostedEmbedding)
    invalid("embeddings.model", `must be ${hostedEmbedding} for OpenAI`);
  object(
    inference,
    "inference",
    local ? ["model", "contextTokens"] : ["extractModel", "decisionModel"],
  );
  let resolvedInference;
  if (local) {
    const { contextTokens } = inference;
    if (!Number.isSafeInteger(contextTokens) || contextTokens <= 0)
      invalid("inference.contextTokens", "must be a positive integer");
    resolvedInference = {
      model: model(inference.model, "inference.model", true),
      contextTokens,
    };
  } else {
    resolvedInference = {
      extractModel: model(inference.extractModel, "inference.extractModel"),
      decisionModel: model(inference.decisionModel, "inference.decisionModel"),
    };
  }
  return Object.freeze({
    provider,
    endpoint,
    inference: Object.freeze(resolvedInference),
    embeddings: Object.freeze({ model: embeddingModel }),
    profile,
  });
}

function activePlan(config) {
  object(config, "config", ["activeProfile", "profiles"]);
  const { activeProfile, profiles } = config;
  object(profiles, "profiles");
  if (
    typeof activeProfile !== "string" ||
    !Object.hasOwn(profiles, activeProfile)
  ) {
    invalid("activeProfile", "must name a configured profile");
  }
  let selected;
  for (const [name, value] of Object.entries(profiles)) {
    if (!/^[\w.-]+$/.test(name))
      invalid(
        "profile name",
        "must use letters, digits, dots, underscores, or hyphens",
      );
    const plan = profilePlan(value, name);
    if (name === activeProfile) selected = plan;
  }
  return selected;
}

function modelConfigPath() {
  const xdg = process.env.XDG_CONFIG_HOME;
  return join(
    xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".config"),
    "weft",
    "config.json",
  );
}

/** Load the user configuration; only an absent file selects the legacy defaults. */
export function readModelConfig() {
  const path = modelConfigPath();
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    // A dangling config symlink is not an absent config.
    if (error.code === "ENOENT" && !lstatSync(path, { throwIfNoEntry: false }))
      return defaults;
    throw new Error(
      `Cannot read Weft model configuration (${error.code ?? "unknown error"}).`,
    );
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch {
    invalid("file", "must contain valid JSON");
  }
  activePlan(config);
  return config;
}

export function resolveModelPlan(config, operation) {
  if (operation !== "process" && operation !== "search")
    throw new Error("Unsupported Weft model operation.");
  return activePlan(config);
}

/** Printable effective settings only; does not probe the provider or read credentials. */
export function showModelConfig(config = readModelConfig()) {
  return JSON.stringify(
    {
      configPath: modelConfigPath(),
      source:
        config === defaults ? "built-in defaults (file absent)" : "configured",
      ...activePlan(config),
    },
    null,
    2,
  );
}

export function assertHostedOnly(operation, config = readModelConfig()) {
  const plan = activePlan(config);
  if (plan.provider !== "openai") {
    throw new Error(
      `${operation} requires an OpenAI profile and cannot run with the active Ollama profile.`,
    );
  }
  return plan;
}
