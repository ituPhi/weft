#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Connection, Database } from "@ladybugdb/core";
import { resolveRepoMemory } from "../lib/repo-memory.mjs";

async function init() {
  const { dbPath } = await resolveRepoMemory(process.cwd());
  const { ensureSchema } = await import("../dist/schema.js").catch((error) => {
    if (error.code === "ERR_MODULE_NOT_FOUND") {
      throw new Error(
        "Weft is not built. Run `pnpm run build` in the Weft checkout.",
        {
          cause: error,
        },
      );
    }
    throw error;
  });
  await mkdir(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  try {
    const connection = new Connection(db);
    try {
      await ensureSchema(connection);
    } finally {
      await connection.close();
    }
  } finally {
    await db.close();
  }
  console.log(`Weft memory ready at ${dbPath}`);
}

const args = process.argv.slice(2);
if (args.length !== 1 || args[0] !== "init") {
  console.error("Usage: weft init");
  process.exitCode = 1;
} else {
  try {
    await init();
  } catch (error) {
    console.error(`weft: ${error.message}`);
    process.exitCode = 1;
  }
}
