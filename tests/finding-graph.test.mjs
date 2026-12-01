import assert from "node:assert/strict";
import test from "node:test";
import { Connection, Database } from "@ladybugdb/core";
import {
  finishFinding,
  pendingPacketById,
  pendingPackets,
  recordSignals,
} from "../lib/finding-graph.mjs";

async function database(t) {
  const db = new Database();
  const conn = new Connection(db);
  t.after(async () => {
    await conn.close();
    await db.close();
  });
  async function query(cypher) {
    const result = await conn.query(cypher);
    try {
      return await result.getAll();
    } finally {
      result.close();
    }
  }
  for (const table of [
    "NODE TABLE Entry (id STRING PRIMARY KEY, sessionId STRING, entryId STRING, project STRING, role STRING, timestamp STRING, text STRING, blocks STRING)",
    "NODE TABLE Session (id STRING PRIMARY KEY, project STRING, cwd STRING)",
    "NODE TABLE Finding (id STRING PRIMARY KEY, project STRING, sessionId STRING, version STRING, kind STRING, judgment STRING, status STRING, snapshot STRING, draft STRING)",
    "NODE TABLE Takeaway (id STRING PRIMARY KEY)",
    "REL TABLE HAS_ENTRY (FROM Session TO Entry)",
    "REL TABLE FINDING_EVIDENCE (FROM Finding TO Entry)",
    "REL TABLE RELATED_TO (FROM Entry TO Entry, findingId STRING, version STRING, relation STRING, judgment STRING)",
  ])
    await query(`CREATE ${table}`);
  return { conn, query };
}

const answer = (choice, probability = 0.95) => ({
  choice,
  probabilities: [{ value: choice, probability }],
});
const pair = (from, to, relation, signals) => ({
  from,
  to,
  relation: answer(relation),
  signals,
});
const block = (id, text, role = "assistant") => ({ id, text, role });

function input() {
  const comparisons = [
    pair("later", "prior", "confirms", { observed_result: answer("yes") }),
    pair("later", "question", "clarifies", { open_question: answer("yes") }),
    pair("question", "prior", "no_supported_relation", null),
  ];
  return {
    project: "p",
    sessionId: "s",
    cwd: "/p",
    version: "1",
    context: {
      previousTurns: [
        { id: "t1", entries: [block("prior", "Reviewed only", "user")] },
      ],
      currentTurn: {
        id: "t2",
        entries: [
          block("question", "Open issue", "user"),
          { id: "call", role: "assistant", tool: "read" },
          block("later", "First"),
          block("later", "Second"),
        ],
      },
    },
    signals: {
      standalone: [
        { entryId: "question", signals: { open_question: answer("yes") } },
        { entryId: "later", signals: { decision: answer("yes") } },
      ],
      comparisons,
      edges: comparisons
        .slice(0, 2)
        .map((comparison) => ({ ...comparison, type: "RELATED_TO" })),
    },
  };
}

test("writes scoped evidence, direct versioned edges and only eligible queue items", async (t) => {
  const { conn, query } = await database(t);
  await query(`CREATE (:Session {id:'s', project:'p', cwd:'/p'})`);
  await query(
    `CREATE (:Entry {id:'["s","prior"]', sessionId:'s', entryId:'prior', project:'p', role:'user', text:'RAW NOT APPROVED'})`,
  );
  const run = input();
  await recordSignals(conn, run);
  await recordSignals(conn, structuredClone(run));
  const packets = await pendingPackets(conn, "p");
  assert.equal(packets.length, 2);
  assert.equal((await pendingPackets(conn, "p", 1)).length, 1);
  assert.deepEqual(await pendingPackets(conn, "other"), []);
  const paired = packets.find(({ kind }) => kind === "pair");
  assert.deepEqual(await pendingPacketById(conn, "p", paired.id), paired);
  assert.equal(await pendingPacketById(conn, "other", paired.id), null);
  assert.deepEqual(
    paired.evidence.map(({ id, role, text }) => ({ id, role, text })),
    [
      { id: "later", role: "assistant", text: "First\nSecond" },
      { id: "prior", role: "user", text: "Reviewed only" },
    ],
  );
  assert.deepEqual(paired.judgment.signals.observed_result, answer("yes"));
  assert.deepEqual(
    await query(`MATCH (e:Entry {entryId:'prior'}) RETURN e.text AS text`),
    [{ text: "RAW NOT APPROVED" }],
  );
  const edges = () =>
    query(`MATCH (a:Entry)-[r:RELATED_TO]->(b:Entry)
    RETURN a.entryId AS from, b.entryId AS to, r.relation AS relation, r.version AS version ORDER BY version, to`);
  assert.deepEqual(await edges(), [
    { from: "later", to: "prior", relation: "confirms", version: "1" },
    { from: "later", to: "question", relation: "clarifies", version: "1" },
  ]);
  assert.deepEqual(
    await query(
      "MATCH (:Finding)-[r:FINDING_EVIDENCE]->(:Entry) RETURN count(r) AS count",
    ),
    [{ count: 8 }],
  );
  assert.deepEqual(
    await query(
      "MATCH (:Session)-[r:HAS_ENTRY]->(:Entry) RETURN count(r) AS count",
    ),
    [{ count: 4 }],
  );
  await recordSignals(conn, { ...run, version: "2" });
  assert.equal((await edges()).length, 4);
  assert.equal((await pendingPackets(conn, "p")).length, 4);
});

test("rejects wrong direction, call-only sources, and conflicting replay atomically", async (t) => {
  const { conn, query } = await database(t);
  const run = input();
  for (const [from, to] of [
    ["prior", "later"],
    ["later", "call"],
    ["later", "missing"],
  ]) {
    await assert.rejects(
      recordSignals(conn, {
        ...run,
        signals: {
          standalone: [],
          comparisons: [pair(from, to, "no_supported_relation", null)],
        },
      }),
      /directed comparison/,
    );
  }
  assert.deepEqual(await query("MATCH (e:Entry) RETURN count(e) AS count"), [
    { count: 0 },
  ]);
  await recordSignals(conn, run);
  const original = await pendingPackets(conn, "p");
  const changed = input();
  changed.context.currentTurn.entries.push(block("new", "New"));
  changed.signals.standalone.unshift({
    entryId: "new",
    signals: { constraint: answer("yes") },
  });
  changed.signals.standalone[2].signals.decision = answer("yes", 0.8);
  await assert.rejects(
    recordSignals(conn, changed),
    /Conflicting Finding replay/,
  );
  assert.deepEqual(await query("MATCH (e:Entry) RETURN count(e) AS count"), [
    { count: 4 },
  ]);
  changed.signals.standalone[2].signals.decision = answer("yes");
  changed.context.currentTurn.entries[2].text = "Rewritten";
  await assert.rejects(
    recordSignals(conn, changed),
    /Conflicting Finding replay/,
  );
  await assert.rejects(
    recordSignals(conn, { ...run, project: "other" }),
    /Conflicting Session/,
  );
  assert.deepEqual(await pendingPackets(conn, "p"), original);
});

test("finishes each pending finding once and requires both raw IDs for a pair", async (t) => {
  const { conn, query } = await database(t);
  const run = input();
  await recordSignals(conn, run);
  const packets = await pendingPackets(conn, "p");
  const { id } = packets.find(({ kind }) => kind === "pair");
  const single = packets.find(({ kind }) => kind === "standalone");
  for (const evidence of [
    ["later"],
    ["later", "later"],
    ["later", '["s","prior"]'],
    ["later", "prior", "question"],
  ]) {
    await assert.rejects(
      finishFinding(conn, "p", id, { text: "Draft", evidence }),
      /cite reviewed evidence/,
    );
  }
  const sparseEvidence = Array(2);
  sparseEvidence[1] = "later";
  await assert.rejects(
    finishFinding(conn, "p", id, { text: "Draft", evidence: sparseEvidence }),
    /cite reviewed evidence/,
  );
  const draft = { text: "Draft", evidence: ["prior", "later"] };
  await assert.rejects(finishFinding(conn, "other", id, draft), /not pending/);
  await finishFinding(conn, "p", id, draft);
  assert.equal(await pendingPacketById(conn, "p", id), null);
  await finishFinding(conn, "p", single.id, null);
  await assert.rejects(finishFinding(conn, "p", id, null), /not pending/);
  await recordSignals(conn, run);
  assert.deepEqual(await pendingPackets(conn, "p"), []);
  assert.deepEqual(
    await query(
      "MATCH (f:Finding) WHERE f.status <> 'ineligible' RETURN f.status AS status, f.draft AS draft ORDER BY status",
    ),
    [
      { status: "declined", draft: null },
      { status: "drafted", draft: JSON.stringify(draft) },
    ],
  );
  assert.deepEqual(await query("MATCH (t:Takeaway) RETURN count(t) AS count"), [
    { count: 0 },
  ]);
});
