import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Connection, Database } from "@ladybugdb/core";
import { ensureSchema } from "../dist/schema.js";
import { classification } from "../inspector/classification.js";
import { startInspector } from "../lib/inspector.mjs";

async function seed(path, variant) {
  const db = new Database(path);
  const connection = new Connection(db);
  try {
    await ensureSchema(connection);
    const result = await connection.query(`
      CREATE (s:Session {id:'source', startedAt:'2026-01-01', passage:'${variant === "alternate" ? "Alternate summary" : "Session summary"}'}),
             (t:Takeaway {id:'idea', text:'First takeaway', scope:'project', entities:['inspector'], eventScore:0, factScore:0.91}),
             (n:Takeaway {id:'related', text:'Related takeaway'}),
             (e:Entry {id:'message', sessionId:'source', entryId:'turn', role:'user', text:'<b>Original message</b>'}),
             (i:Takeaway {id:'second-hop', text:'Second-hop takeaway'}),
             (:Takeaway {id:'isolated', text:'Isolated takeaway'}),
             (b:Takeaway {id:'busy', text:'Busy takeaway'}),
             (s)-[:HAS_TAKEAWAY]->(t), (t)-[:CITES]->(e), (t)-[:REPEATS]->(n),
             (n)-[:REPEATS {probabilities:'{"REPEATS":0.65,"no_supported_link":0.35}'}]->(t), (n)-[:REPEATS]->(i),
             (p:Entry {id:'prior', entryId:'other'}),
             (f:Finding {id:'idea', kind:'observation'}),
             (s)-[:HAS_ENTRY]->(e), (e)-[:PREVIOUS]->(p),
             (f)-[:FINDING_EVIDENCE]->(e), (p)-[:RELATED_TO]->(e),
             (i)-[:ANSWERS]->(i), (i)-[:CORRECTS]->(i),
             (i)-[:ADDS_DETAIL]->(i), (i)-[:SUPERSEDES]->(i),
             (i)-[:CONFLICTS_WITH]->(i)
    `);
    result.close();
    if (variant === "legacy-classification") {
      (await connection.query("ALTER TABLE Takeaway DROP labels")).close();
    } else if (variant === "local-classification") {
      (
        await connection.query(`
        MATCH (a:Takeaway {id:'related'}), (b:Takeaway {id:'isolated'})
        SET a.labels = ['fact', 'howTo'], b.labels = CAST([] AS STRING[])
      `)
      ).close();
    } else if (variant === "cross-session") {
      const edges = await connection.query(`
        MATCH (s:Session {id:'source'}), (a:Takeaway {id:'idea'}), (b:Takeaway {id:'related'}), (c:Takeaway {id:'second-hop'})
        CREATE (other:Session {id:'other', startedAt:'2026-01-02'}),
               (other)-[:HAS_TAKEAWAY]->(b), (s)-[:HAS_TAKEAWAY]->(c),
               (a)-[:CORRECTS]->(b), (b)-[:ADDS_DETAIL]->(a), (b)-[:ADDS_DETAIL]->(a),
               (c)-[:ANSWERS]->(a)
      `);
      edges.close();
    } else if (variant === "many-nodes") {
      const fanout = await connection.query(`
        MATCH (b:Takeaway {id:'busy'})
        UNWIND range(1, 1001) AS number
        CREATE (n:Takeaway {id:'neighbor-' + CAST(number AS STRING)}), (n)-[:REPEATS]->(b)
      `);
      fanout.close();
    } else if (variant === "many-edges") {
      const fanout = await connection.query(`
        MATCH (b:Takeaway {id:'busy'}), (t:Takeaway {id:'idea'})
        UNWIND range(1, 1501) AS number
        CREATE (b)-[:REPEATS]->(t)
      `);
      fanout.close();
    }
  } finally {
    await connection.close();
    await db.close();
  }
}

async function openInspector(t, variant) {
  const dir = await mkdtemp(join(tmpdir(), "weft-inspector-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "test.lbdb");
  await seed(path, variant);
  const oldPath = process.env.WEFT_DB_PATH;
  process.env.WEFT_DB_PATH = path;
  t.after(() => {
    if (oldPath === undefined) delete process.env.WEFT_DB_PATH;
    else process.env.WEFT_DB_PATH = oldPath;
  });
  const { server, url } = await startInspector(dir);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const api = (route) =>
    fetch(`${url}/api/${route}`, { headers: { "x-weft-inspector": "1" } });
  const get = async (route) => {
    const response = await api(route);
    const data = await response.json();
    assert.equal(response.status, 200, data.error);
    return data;
  };
  return { url, api, get };
}

test("both inspector views distinguish hosted scores from local labels (including an empty selection)", async (t) => {
  const { get } = await openInspector(t, "local-classification");
  const { nodes } = await get("overview");
  for (const [id, expected] of [
    ["related", ["Fact", "How-to"]],
    ["isolated", []],
  ]) {
    const details = await get(`takeaway?id=${id}`);
    const overview = nodes.find(
      (node) => node.kind === "takeaway" && node.id === id,
    );
    for (const takeaway of [details, overview]) {
      assert.equal(takeaway.factScore, null);
      assert.deepEqual(classification(takeaway), {
        kind: "labels",
        labels: expected,
      });
    }
  }
  assert.deepEqual(classification({ labels: null, eventScore: 0 }), {
    kind: "scores",
    scores: [
      ["Event", 0],
      ["Fact", undefined],
      ["How-to", undefined],
      ["Preference", undefined],
    ],
  });
  assert.deepEqual(classification({ labels: null, eventScore: null }), {
    kind: "unrecorded",
  });
});

test("inspector can browse both views without the labels column", async (t) => {
  const { get } = await openInspector(t, "legacy-classification");
  const details = await get("takeaway?id=idea");
  const { nodes } = await get("overview");
  const overview = nodes.find(
    (node) => node.kind === "takeaway" && node.id === "idea",
  );
  for (const takeaway of [details, overview]) {
    assert.equal(takeaway.labels, null);
    assert.equal(takeaway.factScore, 0.91);
    assert.equal(classification(takeaway).kind, "scores");
  }
});

test("inspector serves local read-only browsing from session to evidence and neighboring takeaways", async (t) => {
  const { url, api, get } = await openInspector(t, "many-nodes");
  const html = await fetch(url);
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("cache-control"), "no-store");
  const markup = await html.text();
  assert.match(markup, /Weft Inspector/);
  assert.match(markup, /<select id="database"/);
  assert.equal((await fetch(`${url}/inspector.js`)).status, 200);
  assert.equal((await fetch(`${url}/classification.js`)).status, 200);
  const font = await fetch(`${url}/fonts/geist-latin-wght-normal.woff2`);
  assert.equal(font.headers.get("content-type"), "font/woff2");
  assert.equal(
    Buffer.from(await font.arrayBuffer()).toString("ascii", 0, 4),
    "wOF2",
  );
  const graphAsset = await fetch(`${url}/graph.js`);
  assert.equal(graphAsset.status, 200);
  assert.match(graphAsset.headers.get("content-type"), /^text\/javascript/);
  assert.equal((await fetch(`${url}/api/graph?id=idea`)).status, 403);
  assert.equal((await fetch(`${url}/api/sessions`)).status, 403);
  assert.equal((await fetch(`${url}/api/dashboard`)).status, 403);
  // Totals include insights outside the graph's 1,000-node sample.
  assert.deepEqual(await get("dashboard"), {
    sessions: 1,
    insights: 1006,
    entries: 2,
    citedInsights: 1,
    connections: [],
  });
  assert.equal(
    (await fetch(`${url}/api/sessions`, { method: "POST" })).status,
    405,
  );

  assert.equal((await get("sessions")).items[0].preview, "Session summary");
  assert.deepEqual(await get("sessions?offset=1"), { items: [], more: false });
  assert.equal((await get("session?id=source")).takeaways.items[0].id, "idea");
  const idea = await get("takeaway?id=idea");
  assert.equal(idea.sessionId, "source");
  assert.equal(idea.scope, "project");
  assert.equal(idea.eventScore, 0);
  assert.equal(idea.factScore, 0.91);
  assert.equal(idea.preferenceScore, null);
  assert.deepEqual(idea.entities, ["inspector"]);
  assert.deepEqual(idea.incoming.items[0].probabilities, {
    REPEATS: 0.65,
    no_supported_link: 0.35,
  });
  assert.equal(idea.citations.items[0].text, "<b>Original message</b>");
  assert.equal(idea.citations.items[0].id, "turn");
  assert.equal(idea.citations.items[0].nodeId, "message");
  assert.deepEqual(idea.outgoing.items, [
    { relation: "REPEATS", id: "related", preview: "Related takeaway" },
  ]);
  assert.equal((await get("takeaway?id=related")).incoming.items[0].id, "idea");
  const root = { kind: "takeaway", id: "idea" };
  const session = { kind: "session", id: "source" };
  const evidence = { kind: "entry", id: idea.citations.items[0].nodeId };
  const neighbor = { kind: "takeaway", id: "related" };
  assert.deepEqual(await get("graph?id=idea"), {
    nodes: [
      { ...root, label: "First takeaway" },
      { ...session, label: "Session summary" },
      { ...evidence, label: "<b>Original message</b>" },
      { ...neighbor, label: "Related takeaway" },
    ],
    edges: [
      { source: session, target: root, relation: "HAS_TAKEAWAY" },
      { source: root, target: evidence, relation: "CITES" },
      { source: root, target: neighbor, relation: "REPEATS" },
      { source: neighbor, target: root, relation: "REPEATS" },
    ],
    truncated: false,
  });
  assert.deepEqual(await get("graph?id=isolated"), {
    nodes: [{ kind: "takeaway", id: "isolated", label: "Isolated takeaway" }],
    edges: [],
    truncated: false,
  });
  const overview = await get("overview");
  assert.equal(overview.truncated, true);
  assert.equal(
    overview.nodes.filter(({ kind }) => kind === "takeaway").length,
    1000,
  );
  assert.deepEqual(
    new Set(overview.nodes.map(({ kind }) => kind)),
    new Set(["session", "entry", "takeaway", "finding"]),
  );
  const busy = await get("graph?id=busy");
  assert.equal(busy.truncated, true);
  assert.equal(busy.nodes.length, 51);
  assert.equal(busy.edges.length, 50);
  assert.equal((await api("graph")).status, 400);
  assert.equal((await api("graph?id=missing")).status, 404);
  assert.equal((await api("session?id=missing")).status, 404);
  assert.equal((await api("session?id=source%27%20OR%20true")).status, 404);
});

test("dashboard highlights three distinct cross-session links in stored direction", async (t) => {
  const { get } = await openInspector(t, "cross-session");
  const { connections } = await get("dashboard");
  assert.deepEqual(
    connections.map((p) => [p.fromId, p.relation, p.toId]),
    [
      ["related", "ADDS_DETAIL", "idea"],
      ["idea", "CORRECTS", "related"],
      ["related", "REPEATS", "idea"],
    ],
  );
  assert.equal(connections[0].fromDate, "2026-01-02");
  assert.equal(connections[0].toDate, "2026-01-01");
  assert.equal(connections[0].toText, "First takeaway");
});

test("database selection is per request and limited to local or explicitly supplied files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "weft-inspector-picker-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const checkout = join(dir, "project");
  await mkdir(checkout);
  execFileSync("git", ["init", "-q"], { cwd: checkout });
  const repoDir = join(checkout, ".git", "weft");
  const scratchDir = join(checkout, ".local", "batch");
  await Promise.all([mkdir(repoDir), mkdir(scratchDir, { recursive: true })]);
  await seed(join(repoDir, "memory.lbdb"));
  const scratch = join(scratchDir, "trial.lbdb");
  await seed(scratch, "alternate");
  const explicit = join(dir, "extra.db");
  const unlisted = join(dir, "unlisted.lbdb");
  await Promise.all([
    copyFile(scratch, join(checkout, "backup.lbdb")),
    copyFile(scratch, explicit),
    copyFile(scratch, unlisted),
  ]);
  await symlink(unlisted, join(checkout, "unlisted.lbdb"));

  const oldPath = process.env.WEFT_DB_PATH;
  delete process.env.WEFT_DB_PATH;
  try {
    const { server, url } = await startInspector(checkout, 0, [explicit]);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const api = (route) =>
      fetch(`${url}/api/${route}`, { headers: { "x-weft-inspector": "1" } });
    const get = async (route) => {
      const response = await api(route);
      const data = await response.json();
      assert.equal(response.status, 200, data.error);
      return data;
    };
    assert.equal((await fetch(`${url}/api/databases`)).status, 403);
    const databases = await get("databases");
    assert.deepEqual(
      databases.map(({ label }) => label),
      [
        "Repository memory",
        join("..", "extra.db"),
        join(".local", "batch", "trial.lbdb"),
        "backup.lbdb",
      ],
    );
    const [, extra, trial] = databases;
    assert.equal(
      (await get(`sessions?db=${trial.id}`)).items[0].preview,
      "Alternate summary",
    );
    assert.equal(
      (await get(`session?id=source&db=${extra.id}`)).passage,
      "Alternate summary",
    );
    assert.equal((await get("sessions")).items[0].preview, "Session summary");
    assert.equal(
      (await api(`overview?db=${encodeURIComponent(unlisted)}`)).status,
      400,
    );
  } finally {
    if (oldPath === undefined) delete process.env.WEFT_DB_PATH;
    else process.env.WEFT_DB_PATH = oldPath;
  }
});

test("overview includes the whole small memory graph, using stored keys and directions", async (t) => {
  const { url, api, get } = await openInspector(t);
  assert.equal((await fetch(`${url}/api/overview`)).status, 403);
  assert.equal((await api("graph-start")).status, 404);
  const { nodes, edges, truncated } = await get("overview");
  assert.equal(truncated, false);
  assert.equal(
    nodes.find((n) => n.kind === "takeaway" && n.id === "idea").factScore,
    0.91,
  );
  assert.equal(
    edges.find((e) => e.source.id === "related" && e.target.id === "idea")
      .probabilities.REPEATS,
    0.65,
  );
  const key = ({ kind, id }) => `${kind}:${id}`;
  assert.deepEqual(nodes.map(key).sort(), [
    "entry:message",
    "entry:prior",
    "finding:idea",
    "session:source",
    "takeaway:busy",
    "takeaway:idea",
    "takeaway:isolated",
    "takeaway:related",
    "takeaway:second-hop",
  ]);
  assert.deepEqual(
    nodes.find(({ kind }) => kind === "finding"),
    {
      kind: "finding",
      id: "idea",
      label: "observation",
    },
  );
  assert.deepEqual(
    edges
      .map(
        ({ source, target, relation }) =>
          `${key(source)} ${relation} ${key(target)}`,
      )
      .sort(),
    [
      "entry:message PREVIOUS entry:prior",
      "entry:prior RELATED_TO entry:message",
      "finding:idea FINDING_EVIDENCE entry:message",
      "session:source HAS_ENTRY entry:message",
      "session:source HAS_TAKEAWAY takeaway:idea",
      "takeaway:idea CITES entry:message",
      "takeaway:idea REPEATS takeaway:related",
      "takeaway:related REPEATS takeaway:idea",
      "takeaway:related REPEATS takeaway:second-hop",
      "takeaway:second-hop ADDS_DETAIL takeaway:second-hop",
      "takeaway:second-hop ANSWERS takeaway:second-hop",
      "takeaway:second-hop CONFLICTS_WITH takeaway:second-hop",
      "takeaway:second-hop CORRECTS takeaway:second-hop",
      "takeaway:second-hop SUPERSEDES takeaway:second-hop",
    ],
  );
});

test("overview reports edge truncation without dropping other source kinds", async (t) => {
  const { get } = await openInspector(t, "many-edges");
  const { nodes, edges, truncated } = await get("overview");
  assert.equal(truncated, true);
  assert.equal(nodes.length, 9);
  assert.equal(
    edges.filter(({ source }) => source.kind === "takeaway").length,
    1500,
  );
  assert.equal(
    edges.filter(({ source }) => source.kind !== "takeaway").length,
    5,
  );
});
