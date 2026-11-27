import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Connection, Database } from "@ladybugdb/core";
import { requireRepoMemory } from "../lib/repo-memory.mjs";

const serverFile = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const cliFile = fileURLToPath(new URL("../scripts/weft.mjs", import.meta.url));

async function availablePort() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  const closed = once(socket, "close");
  socket.close();
  await closed;
  return port;
}

test("capture routes by repository and preserves session cwd", {
  timeout: 15000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "weft-capture-"));
  let child;
  let exited;
  try {
    const repo = join(root, "repo");
    const other = join(root, "other");
    const cwd = join(repo, "nested");
    await mkdir(cwd, { recursive: true });
    await mkdir(other);
    for (const dir of [repo, other]) execFileSync("git", ["init", "-q", dir]);
    const port = await availablePort();
    const env = { ...process.env, WEFT_PORT: String(port) };
    delete env.WEFT_DB_PATH;
    const uninitialized = spawnSync(process.execPath, [serverFile], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(uninitialized.status, 1);
    assert.match(uninitialized.stderr, /weft init/);

    execFileSync(process.execPath, [cliFile, "init"], { cwd, env });
    const { project, dbPath } = await requireRepoMemory(cwd);
    child = spawn(process.execPath, [serverFile], { cwd, env });
    exited = once(child, "close");
    await Promise.race([
      (async () => {
        for await (const data of child.stdout.iterator({
          destroyOnReturn: false,
        })) {
          if (data.toString().includes("Weft listening")) return;
        }
        throw new Error("Capture server closed stdout before listening");
      })(),
      exited.then(([code]) => {
        throw new Error(`Capture server exited: ${code}`);
      }),
    ]);

    const post = (sessionId, fields) =>
      fetch(`http://127.0.0.1:${port}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId,
          entryId: "entry",
          role: "user",
          timestamp: "2026-01-01T00:00:00Z",
          text: "synthetic",
          ...fields,
        }),
        signal: AbortSignal.timeout(5000),
      });
    assert.equal((await post("canonical", { project, cwd })).status, 200);
    assert.equal((await post("legacy", { project: cwd })).status, 200);
    assert.equal((await post("wrong-project", { project: other })).status, 400);
    assert.equal(
      (await post("wrong-cwd", { project, cwd: other })).status,
      400,
    );

    child.kill("SIGTERM");
    assert.deepEqual(await exited, [0, null]);
    const db = new Database(dbPath);
    const connection = new Connection(db);
    try {
      const rows = await connection.query(
        "MATCH (s:Session)-[:HAS_ENTRY]->(e:Entry) RETURN s.id AS id, s.cwd AS cwd, s.project AS project, e.project AS entryProject ORDER BY id",
      );
      try {
        assert.deepEqual(
          await rows.getAll(),
          ["canonical", "legacy"].map((id) => ({
            id,
            cwd,
            project,
            entryProject: project,
          })),
        );
      } finally {
        rows.close();
      }
    } finally {
      await connection.close();
      await db.close();
    }
  } finally {
    child?.kill("SIGKILL");
    await exited;
    await rm(root, { recursive: true, force: true });
  }
});
