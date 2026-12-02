import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Database, Connection } from "@ladybugdb/core";
import { loadReviewedSession, saveReviewLock } from "../lib/session-source.mjs";

test("a repeated takeaway keeps both sources, the later-to-earlier edge and its distribution after reimport", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-repeats-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = join(dir, "run"),
    dbPath = join(dir, "experiment.lbdb");
  const json = (file, value) => writeFile(file, JSON.stringify(value));
  const sessions = [];
  for (const [i, id] of ["old", "new"].entries()) {
    const timestamp = `2026-01-0${i + 1}T00:00:00Z`;
    const path = join(dir, `${id}.jsonl`),
      transcript = `${id}.transcript.json`,
      text = i ? "One database per repo." : "Each repo gets its own database.";
    await mkdir(join(run, id), { recursive: true });
    await writeFile(
      path,
      [
        { type: "session", version: 3, id, cwd: dir, timestamp },
        {
          type: "message",
          id: "entry",
          parentId: null,
          timestamp,
          message: { role: "user", content: text },
        },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n"),
    );
    await json(join(dir, transcript), [{ id: "entry", role: "user", text }]);
    await json(join(run, id, "result.json"), {
      takeaways: [
        {
          text,
          entities: [],
          openQuestions: [],
          scope: "project",
          scores: { event: 0, fact: 1, howTo: 0, preference: 0 },
          evidence: ["entry"],
        },
      ],
    });
    await json(join(run, id, "embeddings.json"), {
      embeddings: [
        {
          embedding: [1, ...Array(1535).fill(0)],
          embeddingModel: "text-embedding-3-small",
          embeddingTextHash: createHash("sha256")
            .update(text, "utf8")
            .digest("hex"),
        },
      ],
    });
    sessions.push({ sessionId: id, path, transcript });
  }
  const manifestPath = join(dir, "manifest.json");
  await json(manifestPath, { project: dir, sessions });
  const probabilities = {
    repeats: 0.7,
    adds_detail: 0.12,
    answers_open_question: 0.05,
    corrects: 0.03,
    supersedes: 0.04,
    conflicts_with: 0.02,
    no_supported_link: 0.04,
  };
  const edge = {
    from: "new/takeaway-1",
    to: "old/takeaway-1",
    relation: "repeats",
  };
  const rel = join(run, "relationships.json");
  const load = () =>
    execFileSync(
      process.execPath,
      [
        fileURLToPath(
          new URL("../scripts/import-session-graph.mjs", import.meta.url),
        ),
        run,
        dbPath,
      ],
      { stdio: "pipe" },
    );
  await json(rel, { edges: [{ ...edge, probabilities }] });
  load();

  // These pre-origin transcripts must replay under either Pi format spelling.
  const reviewed = await Promise.all(
    sessions.map((session) => loadReviewedSession(dir, dir, session)),
  );
  await saveReviewLock(
    run,
    sessions,
    reviewed.map(({ digest }) => digest),
  );
  await json(manifestPath, {
    project: dir,
    sessions: sessions.map((session) => ({
      ...session,
      format: "pi-jsonl-v1",
    })),
  });
  load();

  const transcript = join(dir, sessions[0].transcript);
  await json(transcript, [{ id: "entry", role: "user", text: "Each repo" }]);
  assert.throws(load, /Approved review changed since backfill/);
  await json(transcript, reviewed[0].blocks);

  await json(manifestPath, { project: dir, sessions });
  await json(rel, { edges: [edge] });
  load();
  const db = new Database(dbPath, 0, true, true),
    conn = new Connection(db);
  try {
    const result = await conn.query(
      "MATCH (be:Entry)<-[:CITES]-(b:Takeaway)-[r:REPEATS]->(a:Takeaway)-[:CITES]->(ae:Entry) RETURN b.id AS later, a.id AS earlier, be.sessionId AS bSource,ae.sessionId AS aSource,r.probabilities AS probabilities",
    );
    try {
      const rows = await result.getAll();
      assert.equal(rows.length, 1);
      const row = rows[0];
      assert.deepEqual(
        { ...row, probabilities: JSON.parse(row.probabilities) },
        {
          later: edge.from,
          earlier: edge.to,
          bSource: "new",
          aSource: "old",
          probabilities,
        },
      );
    } finally {
      result.close();
    }
  } finally {
    await conn.close();
    await db.close();
  }
});
