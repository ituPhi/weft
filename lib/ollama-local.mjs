import { Agent } from "undici";

// Never inherit Node's HTTP(S)_PROXY dispatcher. Resolve localhost ourselves so
// an OS hosts entry cannot change the destination of reviewed evidence either.
const loopbackDispatcher = new Agent({
  connect: {
    lookup(hostname, options, callback) {
      if (hostname !== "localhost")
        return callback(new Error("Expected localhost"));
      const family = options.family === 6 ? 6 : 4;
      const address = family === 6 ? "::1" : "127.0.0.1";
      if (options.all) callback(null, [{ address, family }]);
      else callback(null, address, family);
    },
  },
});

const timeoutMs = 85_000;
const maxBodyBytes = 32 * 1024 * 1024;
const loopback = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i;
const modelId = /^[\w.-]+(?:\/[\w.-]+)*(?::[\w.-]+)?$/;
const remoteTag = /(?:^|[/:._-])(?:cloud|hosted)(?:$|[/:._-])/i;
const isRemote = (info) => info?.remote_host || info?.remote_model;
const tagOf = (name) => (name.includes(":") ? name : `${name}:latest`);

async function readJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Ollama returned no response body.");
  try {
    const chunks = [];
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBodyBytes) {
        void reader.cancel().catch(() => {});
        throw new Error("Ollama response exceeds the HTTP size limit.");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
  } finally {
    reader.releaseLock();
  }
}

export function localOllama(endpoint, name, purpose) {
  // Check spelling before URL normalization can erase paths or credentials.
  const base =
    typeof endpoint === "string" &&
    endpoint === endpoint.trim() &&
    loopback.test(endpoint)
      ? URL.parse(endpoint)?.origin
      : undefined;
  if (!base) throw new Error("Ollama requires a loopback HTTP(S) origin.");
  if (
    typeof name !== "string" ||
    name !== name.trim() ||
    !modelId.test(name) ||
    remoteTag.test(name)
  )
    throw new Error(
      `Ollama requires a local ${purpose} model, not a cloud model.`,
    );
  const tag = tagOf(name);
  const matchesModel = (value) =>
    typeof value === "string" && tagOf(value) === tag;

  async function request(api, body) {
    const payload = body && JSON.stringify({ ...body, model: tag });
    if (payload && Buffer.byteLength(payload) > maxBodyBytes)
      throw new Error("Ollama request exceeds the HTTP size limit.");
    const response = await fetch(`${base}/api/${api}`, {
      ...(payload && {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      }),
      dispatcher: loopbackDispatcher,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`Ollama ${api} returned HTTP ${response.status}.`);
    }
    return readJson(response);
  }

  async function installedDigest() {
    const result = await request("tags");
    const matches = Array.isArray(result?.models)
      ? result.models.filter((item) =>
          [item?.name, item?.model].some(matchesModel),
        )
      : [];
    const installed = matches[0];
    if (
      matches.length !== 1 ||
      isRemote(installed) ||
      typeof installed.digest !== "string" ||
      !/^(?:sha256:)?[a-f0-9]{64}$/i.test(installed.digest)
    )
      throw new Error(
        `Ollama requires an installed local ${purpose} model with a digest: ${tag}.`,
      );
    return installed.digest.toLowerCase().replace(/^sha256:/, "");
  }

  function requireDigest(actual, expected) {
    if (expected !== undefined && actual !== expected)
      throw new Error(`Ollama ${purpose} model changed during use: ${tag}.`);
  }

  return {
    installedDigest,
    async verify(expected) {
      const digest = await installedDigest();
      requireDigest(digest, expected);
      const info = await request("show", {});
      if (
        isRemote(info) ||
        !info?.model_info ||
        typeof info.model_info !== "object" ||
        Array.isArray(info.model_info) ||
        !Object.keys(info.model_info).length
      )
        throw new Error(
          `Ollama ${purpose} model could not be verified as local: ${tag}.`,
        );
      return digest;
    },
    // Generation names a mutable tag. Reject output if the manifest has changed.
    async requireUnchanged(digest) {
      requireDigest(await installedDigest(), digest);
    },
    matchesModel,
    chat: (body) => request("chat", body),
    async embed(input) {
      const result = await request("embed", { input, truncate: false });
      if (!matchesModel(result?.model))
        throw new Error("Ollama returned an unexpected embedding model.");
      return result.embeddings;
    },
  };
}
