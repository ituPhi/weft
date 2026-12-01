import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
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

async function takeaway(connection, id) {
  const [info] = await rows(
    connection,
    `
    MATCH (t:Takeaway {id:$id})
    OPTIONAL MATCH (s:Session)-[:HAS_TAKEAWAY]->(t)
    RETURN t.id AS id, s.id AS sessionId, t.text AS text, t.scope AS scope
    ORDER BY sessionId LIMIT 1
  `,
    { id },
  );
  if (!info) return null;
  const citations = await rows(
    connection,
    `
    MATCH (:Takeaway {id:$id})-[:CITES]->(e:Entry)
    RETURN e.entryId AS id, e.sessionId AS sessionId, e.role AS role,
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
  return page(
    await rows(
      connection,
      `
    MATCH (:Takeaway {id:$id})${edge}(t:Takeaway)
    RETURN label(r) AS relation, t.id AS id, left(t.text, 240) AS preview
    ORDER BY relation, id LIMIT ${pageSize + 1}
  `,
      { id },
    ),
  );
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

export async function startInspector(cwd) {
  const dbPath = process.env.WEFT_DB_PATH
    ? resolve(cwd, process.env.WEFT_DB_PATH)
    : (await requireRepoMemory(cwd)).dbPath;
  if (!(await stat(dbPath, { throwIfNoEntry: false }))?.isFile()) {
    throw new Error(`Weft database is not a file: ${dbPath}`);
  }
  const assets = new Map(
    await Promise.all(
      [
        ["/", "index.html", "text/html; charset=utf-8"],
        ["/inspector.js", "inspector.js", "text/javascript; charset=utf-8"],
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

  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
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

    let query;
    if (pathname === "/api/sessions") {
      const offset = Number(searchParams.get("offset") ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0)
        return json(400, { error: "Invalid session offset." });
      query = (connection) => sessions(connection, offset);
    } else if (pathname === "/api/session" || pathname === "/api/takeaway") {
      const id = searchParams.get("id");
      if (!id) return json(400, { error: "Missing ID." });
      const lookup = pathname === "/api/session" ? session : takeaway;
      query = (connection) => lookup(connection, id);
    } else {
      return json(404, { error: "Not found." });
    }
    try {
      const data = await readDatabase(dbPath, query);
      return data ? json(200, data) : json(404, { error: "No matching item." });
    } catch (error) {
      return json(503, {
        error: `Could not read the database. If capture or import is running, stop it and reload.\n${error.message}`,
      });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  return { server, url: `http://${host}:${server.address().port}`, dbPath };
}
