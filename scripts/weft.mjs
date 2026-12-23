#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveRepoMemory } from "../lib/repo-memory.mjs";

async function init(upgrades) {
  const { Connection, Database } = await import("@ladybugdb/core");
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
if (command === "config" && flag === "show" && !extra.length) {
  try {
    const { showModelConfig } = await import("../lib/model-config.mjs");
    console.log(showModelConfig());
  } catch (error) {
    console.error(`weft: ${error.message}`);
    process.exitCode = 1;
  }
} else if (command === "sessions") {
  try {
    const { sessions } = await import("./sessions.mjs");
    await sessions(process.argv.slice(3));
  } catch {
    console.error("weft sessions: catalog unavailable.");
    process.exitCode = 1;
  }
} else if (command === "bench") {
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
    const { processingPlan } = await import("./process-reviewed.mjs");
    console.log(
      processingPlan().provider === "ollama"
        ? "Local Ollama processing; no hosted model charges. Runtime depends on your models and hardware."
        : await intakeEstimate(flag),
    );
  } catch (error) {
    console.error(`weft: ${error.message}`);
    process.exitCode = 1;
  }
} else if (command === "process") {
  try {
    if (
      !flag ||
      flag.startsWith("-") ||
      extra[0] !== "--approve" ||
      (extra.length !== 1 &&
        !(extra.length === 2 && extra[1] === "--local-only"))
    )
      throw new Error(
        "Usage: weft process <reviewed-batch-directory> --approve [--local-only]\nRun weft config show to check the destination before approving processing. Nothing is imported.",
      );
    const { processApprovedDirectory, processingDestination, processingPlan } =
      await import("./process-reviewed.mjs");
    const plan = processingPlan({ localOnly: extra[1] === "--local-only" });
    console.error(`Processing destination: ${processingDestination(plan)}`);
    await processApprovedDirectory(resolve(flag), plan);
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
  (flag !== undefined &&
    flag !== "--upgrade-v7" &&
    flag !== "--upgrade-v8" &&
    flag !== "--upgrade-v9")
) {
  console.error(
    "Usage: weft config show\n       weft init [--upgrade-v7 | --upgrade-v8 | --upgrade-v9]\n       weft sessions --help\n       weft intake [project-directory | --resume batch-directory]\n       weft setup-agent pi [project-directory]\n       weft estimate <reviewed-batch-directory>\n       weft process <reviewed-batch-directory> --approve [--local-only]\n       weft inspect [database-file ...]\n       weft bench {open,check,run} FIXTURE --harness {pi,opencode} --setup {none,current,candidate}",
  );
  process.exitCode = 1;
} else {
  try {
    await init({
      upgradeV7: flag === "--upgrade-v7",
      upgradeV8: flag === "--upgrade-v8",
      upgradeV9: flag === "--upgrade-v9",
    });
  } catch (error) {
    console.error(`weft: ${error.message}`);
    process.exitCode = 1;
  }
}
