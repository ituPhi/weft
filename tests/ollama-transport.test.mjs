import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { promisify } from "node:util";

async function listen(t, listener) {
  const server = createServer(listener);
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("local Ollama traffic bypasses environment proxies, including for localhost", async (t) => {
  const proxied = [];
  const proxy = await listen(t, (req, res) => {
    proxied.push(req.url);
    res.writeHead(502).end();
  });
  const direct = [];
  const endpoint = await listen(t, async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    direct.push([req.url, JSON.parse(text)]);
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        model: "test:latest",
        embeddings: [[1, 0]],
        message: { content: "{}" },
      }),
    );
  });
  const script = `import { localOllama } from ${JSON.stringify(new URL("../lib/ollama-local.mjs", import.meta.url).href)};
    for (const endpoint of process.argv.slice(1)) {
      const client = localOllama(endpoint, 'test', 'smoke');
      await client.embed(['synthetic embedding']);
      await client.chat({ messages:[{role:'user',content:'synthetic chat'}] });
    }`;
  await promisify(execFile)(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      script,
      endpoint,
      endpoint.replace("127.0.0.1", "localhost"),
    ],
    {
      env: {
        ...process.env,
        NODE_USE_ENV_PROXY: "1",
        HTTP_PROXY: proxy,
        HTTPS_PROXY: proxy,
        http_proxy: proxy,
        https_proxy: proxy,
        NO_PROXY: "",
        no_proxy: "",
      },
      timeout: 10000,
    },
  );
  assert.deepEqual(proxied, []);
  assert.deepEqual(
    direct.map(([url]) => url),
    ["/api/embed", "/api/chat", "/api/embed", "/api/chat"],
  );
});
