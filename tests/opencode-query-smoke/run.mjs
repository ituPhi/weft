import assert from "node:assert/strict";
import { execFile as exec, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Connection, Database } from "@ladybugdb/core";

const execFile = promisify(exec);
const homeBinary = join(homedir(), ".opencode/bin/opencode");
const binary =
  process.argv[2] ?? (existsSync(homeBinary) ? homeBinary : "opencode");
const plugin = new URL(
  "../../extensions/opencode/weft-plugin.mjs",
  import.meta.url,
);
const marker = randomUUID();
const tool = "weft_query";
const cypher = "MATCH (m:SmokeMarker) RETURN m.value AS marker";
const root = await realpath(
  await mkdtemp(join(tmpdir(), "weft-opencode-smoke-")),
);
const repo = join(root, "repo");
const env = {
  PATH: process.env.PATH,
  HOME: join(root, "home"),
  XDG_CACHE_HOME: join(root, "cache"),
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_DATA_HOME: join(root, "data"),
  XDG_STATE_HOME: join(root, "state"),
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
  OPENCODE_DISABLE_FFF: "1",
  OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_SHARE: "1",
  // Prevent external HTTP requests even if OpenCode attempts ancillary downloads.
  HTTPS_PROXY: "http://127.0.0.1:1",
  HTTP_PROXY: "http://127.0.0.1:1",
  NO_PROXY: "127.0.0.1",
};
let toolOutput;
let providerError;
const server = createServer(async (req, res) => {
  try {
    if (req.method === "GET") {
      res.writeHead(404).end();
      return;
    }
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/chat/completions");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const result = body.messages.find((message) => message.role === "tool");
    let delta = { role: "assistant", content: "Weft query smoke" };
    if (result) toolOutput = result.content;
    // OpenCode also makes a tool-free call to generate the session title.
    if (!result && body.tools?.some((entry) => entry.function.name === tool)) {
      delta = {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "call_smoke",
            type: "function",
            function: { name: tool, arguments: JSON.stringify({ cypher }) },
          },
        ],
      };
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [
      { delta, finish_reason: null },
      { delta: {}, finish_reason: delta.tool_calls ? "tool_calls" : "stop" },
    ]) {
      res.write(
        `data: ${JSON.stringify({ id: "smoke", object: "chat.completion.chunk", model: "smoke", choices: [{ index: 0, ...choice }] })}\n\n`,
      );
    }
    res.end("data: [DONE]\n\n");
  } catch (error) {
    providerError = error;
    res.writeHead(400).end(String(error));
  }
});

try {
  await mkdir(repo);
  await mkdir(env.HOME);
  const options = { cwd: repo, env, encoding: "utf8", timeout: 30_000 };
  assert.equal(execFileSync(binary, ["--version"], options).trim(), "1.18.27");
  await access(plugin);
  execFileSync("git", ["init", "-q"], options);
  const dbDir = join(repo, ".git", "weft");
  await mkdir(dbDir);
  const db = new Database(join(dbDir, "memory.lbdb"));
  const conn = new Connection(db);
  try {
    (
      await conn.query(
        "CREATE NODE TABLE SmokeMarker(value STRING PRIMARY KEY)",
      )
    ).close();
    (await conn.query(`CREATE (:SmokeMarker {value: '${marker}'})`)).close();
  } finally {
    await conn.close();
    await db.close();
  }

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  // OpenCode probes for a global SDK install; the checkout already has the SDK.
  env.NPM_CONFIG_REGISTRY = origin;
  env.OPENCODE_MODELS_URL = origin;
  await writeFile(
    join(repo, "opencode.json"),
    JSON.stringify({
      plugin: [plugin.href],
      enabled_providers: ["local-smoke"],
      model: "local-smoke/smoke",
      small_model: "local-smoke/smoke",
      permission: { "*": "deny", [tool]: "allow" },
      provider: {
        "local-smoke": {
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: `${origin}/v1` },
          models: { smoke: { name: "Smoke", tool_call: true } },
        },
      },
    }),
  );
  const run = execFile(
    binary,
    ["run", "--format", "json", "--print-logs", "Run the Weft smoke query."],
    options,
  );
  // Non-interactive OpenCode reads piped input until EOF before prompting.
  run.child.stdin.end();
  const { stdout, stderr } = await run;
  try {
    if (providerError) throw providerError;
    assert.deepEqual(JSON.parse(toolOutput), {
      rows: [{ marker }],
      truncated: false,
    });
  } catch (error) {
    throw new Error(
      `Expected the exact LadybugDB result from ${tool}.\n${error}\nTool output: ${JSON.stringify(toolOutput)}\n${stdout}\n${stderr}`,
    );
  }
  console.log(
    `OpenCode 1.18.27 discovered ${tool} and returned the LadybugDB marker.`,
  );
} catch (error) {
  console.error(error.message);
  if (error.stdout) console.error(error.stdout);
  process.exitCode = 1;
} finally {
  if (server.listening) await promisify(server.close.bind(server))();
  await rm(root, { recursive: true, force: true });
}
