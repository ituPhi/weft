import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, resolve } from "node:path";
import { Connection, Database } from "@ladybugdb/core";
import type { QueryResult } from "@ladybugdb/core";
import { requireRepoMemory, resolveRepoMemory } from "../lib/repo-memory.mjs";
import { ensureSchema, schemaVersion } from "./schema.js";

const host = "127.0.0.1";
const port = Number(process.env.WEFT_PORT ?? "3847");
const legacyDbPath = process.env.WEFT_DB_PATH;
const maxBodyBytes = 1024 * 1024;

if (legacyDbPath === ":memory:") {
  throw new Error("WEFT_DB_PATH must point to a database file.");
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("WEFT_PORT must be an integer from 1 to 65535.");
}

type Message = {
  sessionId: string;
  entryId: string;
  project: string;
  cwd: string;
  role: "user" | "assistant";
  timestamp: string;
  text: string;
};

function parseMessage(value: unknown): Message | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return;
  const {
    sessionId,
    entryId,
    project,
    cwd,
    role,
    timestamp,
    text,
    repository,
  } = value as Record<string, unknown>;
  if (
    (repository !== undefined && typeof repository !== "boolean") ||
    (repository === true && serverProject === undefined) ||
    typeof sessionId !== "string" ||
    !sessionId.trim() ||
    typeof entryId !== "string" ||
    !entryId.trim() ||
    typeof project !== "string" ||
    !project.trim() ||
    (cwd !== undefined && (typeof cwd !== "string" || !cwd.trim())) ||
    (role !== "user" && role !== "assistant") ||
    typeof timestamp !== "string" ||
    !Number.isFinite(Date.parse(timestamp)) ||
    typeof text !== "string" ||
    !text.trim()
  )
    return;
  return {
    sessionId,
    entryId,
    project,
    cwd: cwd ?? project,
    role,
    timestamp,
    text,
  };
}

function reply(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function closeResult(result: QueryResult | QueryResult[]): void {
  for (const rowset of Array.isArray(result) ? result : [result])
    rowset.close();
}

// An explicit path keeps the legacy server usable outside a Git repository.
const { dbPath: databasePath, project: serverProject } = legacyDbPath
  ? { dbPath: resolve(legacyDbPath), project: undefined }
  : await requireRepoMemory(process.cwd());
console.log(`Weft database: ${databasePath}`);
const db = new Database(databasePath);
const connection = new Connection(db);
try {
  await ensureSchema(connection);
} catch (error) {
  await connection.close().catch(() => {});
  await db.close().catch(() => {});
  throw new Error(
    `Could not open ${databasePath}: ${error instanceof Error ? error.message : String(error)}`,
  );
}
const insert = await connection.prepare(`
  MERGE (s:Session {id: $sessionId}) ON CREATE SET s.project = $project, s.cwd = $cwd
  MERGE (m:Entry {id: $id})
  ON CREATE SET m.sessionId = $sessionId, m.entryId = $entryId,
    m.project = $project, m.role = $role, m.timestamp = $timestamp, m.text = $text
  MERGE (s)-[:HAS_ENTRY]->(m)
`);

async function belongsToRepo(path: string, project: string): Promise<boolean> {
  if (path === project) return true;
  if (!isAbsolute(path)) return false;
  try {
    return (await resolveRepoMemory(path)).project === project;
  } catch {
    return false;
  }
}

// Keep writes on this connection in order, even if requests overlap.
let lastWrite = Promise.resolve();
function store(message: Message): Promise<void> {
  const write = lastWrite.then(async () => {
    // Encode the pair without relying on a delimiter not appearing in either ID.
    const id = JSON.stringify([message.sessionId, message.entryId]);
    closeResult(await connection.execute(insert, { id, ...message }));
  });
  lastWrite = write.catch(() => {});
  return write;
}

const server = createServer(
  async (request: IncomingMessage, response: ServerResponse) => {
    if (request.url !== "/messages")
      return reply(response, 404, { error: "Not found" });
    if (request.method !== "POST") {
      response.setHeader("allow", "POST");
      return reply(response, 405, { error: "Use POST" });
    }
    if (
      request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
      "application/json"
    ) {
      return reply(response, 415, { error: "Use application/json" });
    }

    const chunks: Buffer[] = [];
    let bytes = 0;
    try {
      // Leave the socket open long enough to send a 413 for an oversized request.
      for await (const chunk of request.iterator({
        destroyOnReturn: false,
      }) as AsyncIterable<Buffer>) {
        bytes += chunk.length;
        if (bytes > maxBodyBytes) {
          response.setHeader("connection", "close");
          return reply(response, 413, { error: "Message body exceeds 1 MiB" });
        }
        chunks.push(chunk);
      }
    } catch {
      if (!response.destroyed)
        reply(response, 400, { error: "Could not read request" });
      return;
    }

    let message: Message | undefined;
    try {
      message = parseMessage(
        JSON.parse(Buffer.concat(chunks).toString("utf8")),
      );
    } catch {
      return reply(response, 400, { error: "Invalid JSON" });
    }
    if (!message)
      return reply(response, 400, { error: "Invalid message fields" });

    if (serverProject) {
      if (
        !(await belongsToRepo(message.project, serverProject)) ||
        (message.cwd !== message.project &&
          !(await belongsToRepo(message.cwd, serverProject)))
      ) {
        return reply(response, 400, {
          error: "Message is not for this repository",
        });
      }
      message.project = serverProject;
    }

    try {
      await store(message);
      reply(response, 200, { ok: true });
    } catch {
      // Don't log query parameters or message contents.
      console.error("Could not store message in LadybugDB.");
      reply(response, 500, { error: "Could not store message" });
    }
  },
);

server.listen(port, host, () =>
  console.log(
    `Weft listening at http://${host}:${port} (schema v${schemaVersion})`,
  ),
);

function stop(): void {
  server.close(async () => {
    try {
      await lastWrite;
      await connection.close();
      await db.close();
    } catch {
      console.error("Could not close LadybugDB.");
      process.exitCode = 1;
    }
  });
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
