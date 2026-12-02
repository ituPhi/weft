#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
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
if (command === "bench") {
  const child = spawnSync(
    "python3",
    ["-E", "-B", "-m", "benchmarks.isolated.bench", ...process.argv.slice(3)],
    { cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: "inherit" },
  );
  if (child.error) console.error(`weft bench: ${child.error.message}`);
  process.exitCode = child.status ?? 1;
} else if (command === "inspect" && flag === undefined) {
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
    "Usage: weft init [--upgrade-v7 | --upgrade-v8]\n       weft inspect\n       weft bench {open,check,run} FIXTURE --harness {pi,opencode} --setup {none,current,candidate}",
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
