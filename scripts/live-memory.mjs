#!/usr/bin/env node
import { Connection, Database } from "@ladybugdb/core";
import { schemaVersion } from "../dist/schema.js";
import {
  finishFinding,
  pendingPacketById,
  pendingPackets,
  recordSignals,
} from "../lib/finding-graph.mjs";
import {
  classifyPacket,
  draftFinding,
  parseLiveCommand,
  pendingLimit,
} from "../lib/live-worker.mjs";
import { requireRepoMemory } from "../lib/repo-memory.mjs";

async function withMemory(dbPath, readOnly, run) {
  const db = new Database(dbPath, 0, true, readOnly);
  try {
    const conn = new Connection(db);
    try {
      // Check only: this worker must never initialize or migrate a database.
      const tables = await conn.query("CALL show_tables() RETURN name");
      let hasSchema;
      try {
        hasSchema = (await tables.getAll()).some(
          ({ name }) => name === "WeftSchema",
        );
      } finally {
        tables.close();
      }
      if (!hasSchema) throw new Error("No Weft schema. Run `weft init` first.");
      const result = await conn.query(
        "MATCH (s:WeftSchema) RETURN s.id AS id, s.version AS version LIMIT 2",
      );
      try {
        const [schema, extra] = await result.getAll();
        if (
          extra ||
          schema?.id !== "weft" ||
          schema.version !== schemaVersion
        ) {
          throw new Error(
            `Expected Weft schema v${schemaVersion}. Run \`weft init\` or perform the explicit migration first.`,
          );
        }
      } finally {
        result.close();
      }
      return await run(conn);
    } finally {
      await conn.close();
    }
  } finally {
    await db.close();
  }
}

async function main(args) {
  const { command, target, approved } = parseLiveCommand(args);
  const { project, dbPath } = await requireRepoMemory(process.cwd());
  if (command === "pending") {
    return withMemory(dbPath, true, (conn) =>
      target === undefined
        ? pendingPackets(conn, project, pendingLimit)
        : pendingPacketById(conn, project, target),
    );
  }
  // Preflight read-only so even an existing empty file is never initialized by
  // this worker. The writable handle then holds LadybugDB's cross-process lock
  // across lookup, model call, receipt and graph commit. No overlapping writer.
  await withMemory(dbPath, true, () => {});
  return withMemory(dbPath, false, (conn) => {
    const apiKey = process.env.OPENAI_API_KEY;
    return command === "classify"
      ? classifyPacket(conn, project, target, {
          approved,
          recordSignals,
          apiKey,
        })
      : draftFinding(conn, project, target, {
          approved,
          pendingPacketById,
          finishFinding,
          apiKey,
        });
  });
}

try {
  console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));
} catch (error) {
  console.error(`weft live-memory: ${error.message}`);
  process.exitCode = 1;
}
