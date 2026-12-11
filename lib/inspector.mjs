import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { join, relative, resolve } from "node:path";
import { Connection, Database } from "@ladybugdb/core";
import { requireRepoMemory } from "./repo-memory.mjs";

const host = "127.0.0.1";
const pageSize = 50;

async function rows(connection, cypher, params = {}) {
  const statement = await connection.prepare(cypher);
  const result = await connection.execute(statement, params);
  try {
    return await result.getAll();
  } finally {
    result.close();
  }
}

function page(items) {
  return { items: items.slice(0, pageSize), more: items.length > pageSize };
}

async function dashboard(connection) {
  // Aggregate at the source: the session list and graph are both paginated or sampled.
  const totals = {};
  for (const [key, pattern] of [
    ["sessions", "(:Session)"],
    ["insights", "(:Takeaway)"],
    ["entries", "(:Entry)"],
  ]) {
    const [row] = await rows(
      connection,
      `MATCH ${pattern} RETURN count(*) AS n`,
    );
    totals[key] = Number(row.n);
  }
  const [cited] = await rows(
    connection,
    "MATCH (t:Takeaway)-[:CITES]->(:Entry) RETURN count(DISTINCT t.id) AS n",
  );
  const connections = await rows(
    connection,
    `
    MATCH (s:Session)-[:HAS_TAKEAWAY]->(a:Takeaway)-[r]->(b:Takeaway)<-[:HAS_TAKEAWAY]-(other:Session)
    WHERE s.id <> other.id AND a.id <> b.id
    RETURN DISTINCT a.id AS fromId, left(a.text, 241) AS fromText, s.startedAt AS fromDate,
           b.id AS toId, left(b.text, 241) AS toText, other.startedAt AS toDate,
           label(r) AS relation, CASE WHEN label(r) = 'REPEATS' THEN 1 ELSE 0 END AS priority
    ORDER BY priority, fromDate DESC, fromId, toId, relation, toDate DESC LIMIT 3
  `,
  );
  return {
    ...totals,
    citedInsights: Number(cited.n),
    connections: connections.map(({ priority, ...pair }) => pair),
  };
}

async function sessions(connection, offset) {
  return page(
    await rows(
      connection,
      `
    MATCH (s:Session)
    RETURN s.id AS id, s.cwd AS cwd, s.startedAt AS startedAt,
           left(s.passage, 180) AS preview
    ORDER BY startedAt DESC, id SKIP $offset LIMIT ${pageSize + 1}
  `,
      { offset },
    ),
  );
}

async function session(connection, id) {
  const [info] = await rows(
    connection,
    `
    MATCH (s:Session {id:$id})
    RETURN s.id AS id, s.cwd AS cwd, s.startedAt AS startedAt,
           left(s.passage, 12000) AS passage, size(s.passage) > 12000 AS passageClipped
  `,
    { id },
  );
  if (!info) return null;
  const takeaways = await rows(
    connection,
    `
    MATCH (:Session {id:$id})-[:HAS_TAKEAWAY]->(t:Takeaway)
    RETURN t.id AS id, left(t.text, 240) AS preview
    ORDER BY id LIMIT ${pageSize + 1}
  `,
    { id },
  );
  return { ...info, takeaways: page(takeaways) };
}

async function takeawayFields(connection, alias) {
  const properties = await rows(
    connection,
    "CALL table_info('Takeaway') RETURN name",
  );
  const names = new Set(properties.map(({ name }) => name));
  return [
    "scope",
    "entities",
    "openQuestions",
    "eventScore",
    "factScore",
    "howToScore",
    "preferenceScore",
    "labels",
  ]
    .map(
      (field) =>
        `${names.has(field) ? `${alias}.${field}` : "NULL"} AS ${field}`,
    )
    .join(", ");
}

function linkScores(edge) {
  try {
    const values = JSON.parse(edge?.probabilities ?? "null");
    if (
      values &&
      !Array.isArray(values) &&
      typeof values === "object" &&
      Object.values(values).every((n) => Number.isFinite(n) && n >= 0 && n <= 1)
    )
      return { probabilities: values };
  } catch {
    /* Historical or malformed distribution. */
  }
  return {};
}

async function takeaway(connection, id) {
  const [info] = await rows(
    connection,
    `
    MATCH (t:Takeaway {id:$id})
    OPTIONAL MATCH (s:Session)-[:HAS_TAKEAWAY]->(t)
    RETURN t.id AS id, s.id AS sessionId, t.text AS text, ${await takeawayFields(connection, "t")}
    ORDER BY sessionId LIMIT 1
  `,
    { id },
  );
  if (!info) return null;
  const citations = await rows(
    connection,
    `
    MATCH (:Takeaway {id:$id})-[:CITES]->(e:Entry)
    RETURN e.entryId AS id, e.id AS nodeId, e.sessionId AS sessionId, e.role AS role,
           e.timestamp AS timestamp, left(e.text, 12000) AS text,
           size(e.text) > 12000 AS clipped
    ORDER BY timestamp, id LIMIT ${pageSize + 1}
  `,
    { id },
  );
  // Match any edge between takeaways, including types introduced by newer schemas.
  const outgoing = await neighbors(connection, id, "outgoing");
  const incoming = await neighbors(connection, id, "incoming");
  return { ...info, citations: page(citations), outgoing, incoming };
}

async function neighbors(connection, id, direction) {
  const edge = direction === "outgoing" ? "-[r]->" : "<-[r]-";
  const related = await rows(
    connection,
    `
    MATCH (:Takeaway {id:$id})${edge}(t:Takeaway)
    RETURN label(r) AS relation, r AS edge, t.id AS id, left(t.text, 240) AS preview
    ORDER BY relation, id LIMIT ${pageSize + 1}
  `,
    { id },
  );
  return page(
    related.map(({ edge, ...item }) => ({ ...item, ...linkScores(edge) })),
  );
}

async function graph(connection, id) {
  const [center] = await rows(
    connection,
    `MATCH (t:Takeaway {id:$id}) RETURN left(t.text, 240) AS label`,
    { id },
  );
  if (!center) return null;

  const root = { kind: "takeaway", id };
  const nodes = [{ ...root, label: center.label || id }];
  const edges = [];
  const seen = new Set([JSON.stringify(root)]);
  let truncated = false;
  // Query each direction separately to preserve stored direction and bound each result.
  for (const [kind, pattern, property, incoming] of [
    ["session", "<-[r:HAS_TAKEAWAY]-(n:Session)", "passage", true],
    ["entry", "-[r:CITES]->(n:Entry)", "text", false],
    ["takeaway", "-[r]->(n:Takeaway)", "text", false],
    ["takeaway", "<-[r]-(n:Takeaway)", "text", true],
  ]) {
    const excludeSelf =
      kind === "takeaway" && incoming ? "WHERE n.id <> $id" : "";
    const remaining = pageSize - edges.length;
    const neighbors = await rows(
      connection,
      `MATCH (:Takeaway {id:$id})${pattern}
       ${excludeSelf}
       RETURN DISTINCT n.id AS id, left(n.${property}, 240) AS label, label(r) AS relation
       ORDER BY relation, id LIMIT ${remaining + 1}`,
      { id },
    );
    for (const neighbor of neighbors.slice(0, remaining)) {
      const node = { kind, id: neighbor.id };
      const key = JSON.stringify(node);
      if (!seen.has(key)) {
        seen.add(key);
        nodes.push({ ...node, label: neighbor.label || node.id });
      }
      edges.push({
        source: incoming ? node : root,
        target: incoming ? root : node,
        relation: neighbor.relation,
      });
    }
    truncated ||= neighbors.length > remaining;
  }
  return { nodes, edges, truncated };
}

const memoryLabels = {
  Session: "passage",
  Entry: "text",
  Takeaway: "text",
  Finding: "kind",
};
const overviewNodesPerKind = 1000;
const overviewEdgesPerKind = 1500;

async function overview(connection) {
  const nodes = [];
  const edges = [];
  const selected = new Map();
  let truncated = false;
  const kind = (table) => table.toLowerCase();
  const tables = await rows(connection, "CALL show_tables() RETURN name");
  // Sample each table independently so a large table cannot crowd out another kind.
  for (const { name } of tables) {
    if (!Object.hasOwn(memoryLabels, name)) continue;
    const sample = await rows(
      connection,
      `MATCH (n:${name}) RETURN n.id AS id, left(n.${memoryLabels[name]}, 240) AS label
       ${name === "Takeaway" ? `, ${await takeawayFields(connection, "n")}` : ""}
       ORDER BY id LIMIT ${overviewNodesPerKind + 1}`,
    );
    truncated ||= sample.length > overviewNodesPerKind;
    const ids = new Set();
    selected.set(name, ids);
    for (const { id, label, ...properties } of sample.slice(
      0,
      overviewNodesPerKind,
    )) {
      ids.add(id);
      nodes.push({ kind: kind(name), id, label: label || id, ...properties });
    }
  }
  // Follow outgoing edges only, with a separate budget per source kind. Filter
  // to sampled endpoints; node truncation already accounts for omitted endpoints.
  const labels = [...selected.keys()];
  for (const [name, ids] of selected) {
    if (ids.size === 0) continue;
    const sample = await rows(
      connection,
      `UNWIND $ids AS id
       MATCH (s:${name} {id:id})-[r]->(t)
       WHERE label(t) IN $labels
       RETURN s.id AS source, t.id AS target, label(t) AS targetTable, label(r) AS relation
       ${name === "Takeaway" ? ", r AS edge" : ""}
       LIMIT ${overviewEdgesPerKind + 1}`,
      { ids: [...ids], labels },
    );
    truncated ||= sample.length > overviewEdgesPerKind;
    for (const { source, target, targetTable, relation, edge } of sample.slice(
      0,
      overviewEdgesPerKind,
    )) {
      if (!selected.get(targetTable)?.has(target)) continue;
      edges.push({
        source: { kind: kind(name), id: source },
        target: { kind: kind(targetTable), id: target },
        relation,
        ...linkScores(edge),
      });
    }
  }
  return { nodes, edges, truncated };
}

async function readDatabase(dbPath, query) {
  const db = new Database(dbPath, 0, true, true); // read-only
  const connection = new Connection(db);
  try {
    connection.setQueryTimeout(3000);
    return await query(connection);
  } finally {
    try {
      await connection.close();
    } finally {
      await db.close();
    }
  }
}

const itemQueries = {
  "/api/session": session,
  "/api/takeaway": takeaway,
  "/api/graph": graph,
};

async function localDatabasePaths(dir, recursive = false) {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
    if (["ENOENT", "EACCES", "EPERM"].includes(error.code)) return [];
    throw error;
  });
  const paths = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith(".lbdb")) paths.push(path);
    else if (entry.isDirectory() && (recursive || entry.name === ".local")) {
      paths.push(...(await localDatabasePaths(path, true)));
    }
  }
  return paths;
}

async function inspectorDatabases(cwd, extraPaths) {
  const paths = new Map();
  async function add(path, label, required = false) {
    try {
      const dbPath = await realpath(path);
      if (!(await stat(dbPath)).isFile()) {
        if (required) throw new Error(`Weft database is not a file: ${path}`);
        return;
      }
      if (!paths.has(dbPath)) paths.set(dbPath, label ?? relative(cwd, path));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (required) throw new Error(`No database at ${path}`);
    }
  }

  const override = process.env.WEFT_DB_PATH;
  if (override) await add(resolve(cwd, override), undefined, true);
  let repoError;
  const repo = await requireRepoMemory(cwd).catch((error) => {
    repoError = error;
  });
  if (repo) await add(repo.dbPath, "Repository memory");
  for (const path of extraPaths) await add(resolve(cwd, path), undefined, true);

  for (const path of (await localDatabasePaths(cwd)).sort()) await add(path);
  if (!paths.size)
    throw repoError ?? new Error("No local Weft databases found.");
  return Array.from(paths, ([path, label], index) => ({
    id: String(index),
    path,
    label,
  }));
}

export async function startInspector(cwd, port = 0, extraPaths = []) {
  const databases = await inspectorDatabases(resolve(cwd), extraPaths);
  const databasePaths = new Map(databases.map(({ id, path }) => [id, path]));
  const dbPath = databases[0].path;
  const assets = new Map(
    await Promise.all(
      [
        ["/", "index.html", "text/html; charset=utf-8"],
        ["/inspector.js", "inspector.js", "text/javascript; charset=utf-8"],
        ["/graph.js", "graph.js", "text/javascript; charset=utf-8"],
        ["/overview.js", "overview.js", "text/javascript; charset=utf-8"],
        ["/markdown.js", "markdown.js", "text/javascript; charset=utf-8"],
        [
          "/classification.js",
          "classification.js",
          "text/javascript; charset=utf-8",
        ],
        [
          "/fonts/geist-latin-wght-normal.woff2",
          "fonts/geist-latin-wght-normal.woff2",
          "font/woff2",
        ],
      ].map(async ([path, name, type]) => [
        path,
        {
          type,
          content: await readFile(
            new URL(`../inspector/${name}`, import.meta.url),
          ),
        },
      ]),
    ),
  );

  assets.set("/marked.js", {
    type: "text/javascript; charset=utf-8",
    content: await readFile(new URL(import.meta.resolve("marked"))),
  });

  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    function json(status, data) {
      const body = JSON.stringify(data);
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
      });
      res.end(body);
    }

    const address = `${host}:${server.address().port}`;
    if (req.headers.host !== address)
      return json(403, { error: "Use the printed loopback URL." });
    if (req.method !== "GET")
      return json(405, { error: "Only GET is supported." });
    if (!req.url?.startsWith("/") || req.url.startsWith("//"))
      return json(400, { error: "Invalid request path." });
    const { pathname, searchParams } = new URL(`http://${address}${req.url}`);
    const asset = assets.get(pathname);
    if (asset) {
      res.writeHead(200, { "Content-Type": asset.type });
      return res.end(asset.content);
    }
    // Other websites cannot send this header without CORS permission.
    if (req.headers["x-weft-inspector"] !== "1")
      return json(403, { error: "Open the inspector page first." });

    if (pathname === "/api/databases") {
      return json(
        200,
        databases.map(({ id, label }) => ({ id, label })),
      );
    }

    let query;
    if (pathname === "/api/sessions") {
      const offset = Number(searchParams.get("offset") ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0)
        return json(400, { error: "Invalid session offset." });
      query = (connection) => sessions(connection, offset);
    } else if (pathname === "/api/dashboard") {
      query = dashboard;
    } else if (pathname === "/api/overview") {
      query = overview;
    } else if (Object.hasOwn(itemQueries, pathname)) {
      const id = searchParams.get("id");
      if (!id) return json(400, { error: "Missing ID." });
      const lookup = itemQueries[pathname];
      query = (connection) => lookup(connection, id);
    } else {
      return json(404, { error: "Not found." });
    }
    const selected = searchParams.get("db") ?? databases[0].id;
    const selectedPath = databasePaths.get(selected);
    if (!selectedPath) return json(400, { error: "Unknown database." });
    try {
      const data = await readDatabase(selectedPath, query);
      return data ? json(200, data) : json(404, { error: "No matching item." });
    } catch (error) {
      return json(503, {
        error: `Could not read the database. If capture or import is running, stop it and reload.\n${error.message}`,
      });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  return { server, url: `http://${host}:${server.address().port}`, dbPath };
}
