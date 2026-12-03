import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareIntake } from "../scripts/intake.mjs";

test("local intake prepares a private review batch for the selected source", async (t) => {
  const project = await mkdtemp(join(tmpdir(), "weft-intake-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const path = join(project, "session.jsonl"),
    timestamp = new Date().toISOString();
  await writeFile(
    path,
    [
      { type: "session", version: 3, id: "sample", cwd: project, timestamp },
      {
        type: "message",
        id: "entry",
        parentId: null,
        timestamp,
        message: { role: "user", content: "Synthetic review." },
      },
    ]
      .map((v) => JSON.stringify(v))
      .join("\n"),
  );
  const { dir, manifest } = await prepareIntake(
    { project, sessions: [{ path, sessionId: "sample" }] },
    project,
  );
  assert.equal(
    JSON.parse(await readFile(join(dir, manifest.sessions[0].transcript)))[0]
      .origin,
    "new",
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(dir, "manifest.json"))),
    manifest,
  );
  await assert.rejects(
    prepareIntake(
      { project, sessions: [{ path, sessionId: "wrong" }] },
      project,
    ),
    /identity/,
  );
});
