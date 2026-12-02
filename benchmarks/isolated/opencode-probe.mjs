import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";

const treatment = process.argv[2] === "treatment";
assert.ok(treatment || process.argv[2] === "control");
assert.equal(process.env.OPENAI_API_KEY, undefined);
assert.equal(existsSync("/run-auth/key"), false);
const semantic = process.env.WEFT_SEMANTIC_SEARCH === "1";
assert.ok(!semantic || treatment);
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
const tool = "weft_query";
const skill = "weft-memory";
assert.equal(existsSync("reviewed-history"), false);
// Compare against the selected build, not wording from the launcher's skill.
const skillBody = treatment
  ? readFileSync(`/opt/weft/extensions/skills/${skill}/SKILL.md`, "utf8")
      .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
      .trim()
  : "";
const calls = [
  {
    name: "read",
    args: { filePath: process.cwd() },
    verify: (value) => {
      assert.ok(value.includes("<type>directory</type>"));
    },
  },
  ...(treatment
    ? [
        {
          name: "skill",
          args: { name: skill },
          verify: (value) => {
            assert.ok(skillBody && value.includes(skillBody.split("\n")[0]));
          },
        },
        {
          name: tool,
          args: { cypher: "MATCH (n) RETURN count(n) AS nodes" },
          verify: (value) => {
            const result = JSON.parse(value);
            assert.equal(result.truncated, false);
            assert.equal(result.rows.length, 1);
            assert.ok(
              Number.isSafeInteger(result.rows[0].nodes) &&
                result.rows[0].nodes >= 0,
            );
          },
        },
      ]
    : []),
];
const verified = new Set();
let discovered;
let firstRequestInstructsSkillLoad;
let providerError;
const server = createServer(async (req, res) => {
  try {
    // OpenCode may also probe for its global SDK at the local package registry.
    if (req.method === "GET") return res.writeHead(404).end();
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/chat/completions");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const ids = (body.tools ?? []).map((entry) => entry.function.name);
    const replies = new Map(
      body.messages
        .filter((message) => message.role === "tool")
        .map((reply) => [reply.tool_call_id, reply.content]),
    );
    let delta = { role: "assistant", content: "Offline OpenCode probe." };
    // The separate title request has no tools. With read enabled in both arms,
    // its absence identifies those requests without relying on title wording.
    if (ids.includes("read")) {
      firstRequestInstructsSkillLoad ??= body.messages.some(
        (m) =>
          ["system", "developer"].includes(m.role) &&
          JSON.stringify(m.content).includes(
            "For questions about prior project work or decisions, load the weft-memory skill.",
          ),
      );
      const prompts = body.messages
        .filter((m) => ["system", "developer"].includes(m.role))
        .map((m) => JSON.stringify(m.content))
        .join("\n");
      assert.doesNotMatch(
        prompts,
        /semantic search is enabled in this session/i,
      );
      if (semantic) {
        assert.ok(
          prompts.includes(
            "Semantic search is unavailable without OPENAI_API_KEY.",
          ),
          "Selected OpenCode plugin did not advertise semantic search without a key",
        );
        const queryTool = body.tools.find(
          (entry) => entry.function.name === tool,
        );
        assert.ok(queryTool?.function.parameters.properties.query);
      }
      discovered = ids.sort();
      assert.deepEqual(discovered, [
        "glob",
        "grep",
        "read",
        ...(treatment ? ["skill", tool] : []),
      ]);
      for (const { name, verify } of calls) {
        if (replies.has(`call_${name}`)) {
          verify(replies.get(`call_${name}`));
          verified.add(name);
        }
      }
      const next = calls.find(({ name }) => !verified.has(name));
      if (next) {
        delta = {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call_${next.name}`,
              type: "function",
              function: {
                name: next.name,
                arguments: JSON.stringify(next.args),
              },
            },
          ],
        };
      }
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [
      { delta, finish_reason: null },
      { delta: {}, finish_reason: delta.tool_calls ? "tool_calls" : "stop" },
    ]) {
      res.write(
        `data: ${JSON.stringify({ id: "probe", object: "chat.completion.chunk", model: "probe", choices: [{ index: 0, ...choice }] })}\n\n`,
      );
    }
    res.end("data: [DONE]\n\n");
  } catch (error) {
    providerError ??= error;
    res.writeHead(400).end("Probe request failed");
  }
});

try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  config.provider["weft-probe"].options.baseURL = `${origin}/v1`;
  const { stdout } = await new Promise((resolve, reject) => {
    const child = execFile(
      "/opt/opencode",
      ["run", "--format", "json", "Run the offline probe."],
      {
        timeout: 30_000,
        env: {
          ...process.env,
          NPM_CONFIG_REGISTRY: origin,
          OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
        },
      },
      (error, stdout, stderr) =>
        error
          ? reject(
              providerError ??
                new Error(`${error.message}\n${stdout}\n${stderr}`),
            )
          : resolve({ stdout }),
    );
    child.stdin.end();
  });
  if (providerError) throw providerError;
  assert.ok(
    discovered,
    `No model request carried the real tool schema.\n${stdout}`,
  );
  assert.deepEqual(
    [...verified],
    calls.map(({ name }) => name),
    `Missing successful tool result.\n${stdout}`,
  );
  await writeFile(
    "/output/opencode-probe.json",
    `${JSON.stringify(
      {
        arm: process.argv[2],
        semanticSearch: semantic,
        tools: discovered,
        firstRequestInstructsSkillLoad,
        sourceReadable: verified.has("read"),
        skillLoaded: verified.has("skill"),
        querySucceeded: verified.has(tool),
      },
      null,
      2,
    )}\n`,
    { flag: "wx" },
  );
  console.log(`OpenCode offline probe passed (${process.argv[2]}).`);
} finally {
  server.close();
}
