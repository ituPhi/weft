#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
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
} else if (command === "setup-agent" && flag === "pi" && extra.length <= 1) {
  try {
    const { setupPi } = await import("./setup-pi.mjs");
    await setupPi(extra[0] ?? process.cwd());
  } catch (error) {
    console.error(`weft: ${error.message}`);
    process.exitCode = 1;
  }
} else if (command === "estimate" && flag && !extra.length) {
  try {
    const { intakeEstimate } = await import("../lib/intake-estimate.mjs");
    console.log(await intakeEstimate(flag));
  } catch (error) {
    console.error(`weft: ${error.message}`);
    process.exitCode = 1;
  }
} else if (command === "process") {
  try {
    if (
      !flag ||
      flag.startsWith("-") ||
      extra.length !== 1 ||
      extra[0] !== "--approve"
    )
      throw new Error(
        "Usage: weft process <reviewed-batch-directory> --approve\nApproval sends the reviewed batch to OpenAI for paid extraction, classification, embeddings and relationship checks. Nothing is imported.",
      );
    const dir = resolve(flag);
    if (!process.env.OPENAI_API_KEY) {
      try {
        process.loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    const { processReviewedBatch } = await import(
      "../lib/pipeline/process-batch.mjs"
    );
    const { run } = await processReviewedBatch({
      manifestPath: join(dir, "manifest.json"),
      runDirectory: join(dir, "run-01"),
      approved: true,
      onProgress: (message) => console.error(message),
    });
    console.log(
      `Processing complete: ${run}\nReview each session's classified.json and the batch relationships.json. Nothing was imported.\nNext: review the results and choose a database for local import (docs/agent-import.md).\nSet up your agent: run weft setup-agent pi from the target checkout to enable the query tool and memory skill.`,
    );
  } catch (error) {
    console.error(`weft: ${error.message}`);
    process.exitCode = 1;
  }
} else if (
  command === "intake" &&
  (flag === "--resume" ? extra.length === 1 : !extra.length)
) {
  try {
    const { intake, reviewIntake } = await import("./intake.mjs");
    if (flag === "--resume") await reviewIntake(extra[0]);
    else await intake(flag ?? process.cwd());
  } catch (error) {
    console.error(`weft: ${error.message}`);
    process.exitCode = 1;
  }
} else if (command === "inspect") {
  try {
    const { startInspector } = await import("../lib/inspector.mjs");
    const { url, dbPath } = await startInspector(
      process.cwd(),
      0,
      flag === undefined ? [] : [flag, ...extra],
    );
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
    "Usage: weft init [--upgrade-v7 | --upgrade-v8]\n       weft intake [project-directory | --resume batch-directory]\n       weft setup-agent pi [project-directory]\n       weft estimate <reviewed-batch-directory>\n       weft process <reviewed-batch-directory> --approve\n       weft inspect [database-file ...]\n       weft bench {open,check,run} FIXTURE --harness {pi,opencode} --setup {none,current,candidate}",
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
