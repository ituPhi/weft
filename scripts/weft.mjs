#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Connection, Database } from "@ladybugdb/core";
import { resolveRepoMemory } from "../lib/repo-memory.mjs";

async function init(upgrades) {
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
      await ensureSchema(connection, upgrades);
    } finally {
      await connection.close();
    }
  } finally {
    await db.close();
  }
  console.log(`Weft memory ready at ${dbPath}`);
}

const [command, flag, ...extra] = process.argv.slice(2);
if (command === "inspect" && flag === undefined) {
  try {
    const { startInspector } = await import("../lib/inspector.mjs");
    const { url, dbPath } = await startInspector(process.cwd());
    console.log(`Weft inspector: ${url}\nDatabase: ${dbPath}`);
  } catch (error) {
    console.error(`weft: ${error.message}`);
    process.exitCode = 1;
  }
} else if (
  command !== "init" ||
  extra.length ||
  (flag !== undefined && flag !== "--upgrade-v7" && flag !== "--upgrade-v8")
) {
  console.error(
    "Usage: weft init [--upgrade-v7 | --upgrade-v8]\n       weft inspect",
  );
  process.exitCode = 1;
} else {
  try {
    await init({
      upgradeV7: flag === "--upgrade-v7",
      upgradeV8: flag === "--upgrade-v8",
    });
  } catch (error) {
    console.error(`weft: ${error.message}`);
    process.exitCode = 1;
  }
}
