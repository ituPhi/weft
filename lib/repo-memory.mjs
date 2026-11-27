import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function resolveRepoMemory(cwd) {
  let stdout;
  try {
    ({ stdout } = await execFileAsync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd },
    ));
  } catch (error) {
    throw new Error(
      `Cannot locate the Git common directory from ${cwd}: ${error.message}`,
      {
        cause: error,
      },
    );
  }

  // The common directory belongs to the repository, not an individual worktree.
  const project = await realpath(stdout.replace(/\r?\n$/, ""));
  return { project, dbPath: join(project, "weft", "memory.lbdb") };
}

export async function requireRepoMemory(cwd) {
  const memory = await resolveRepoMemory(cwd);
  const db = await stat(memory.dbPath, { throwIfNoEntry: false });
  if (!db) {
    throw new Error(
      `No Weft database at ${memory.dbPath}. Run \`weft init\` in this repository.`,
    );
  }
  if (!db.isFile()) {
    throw new Error(`Weft database path is not a file: ${memory.dbPath}`);
  }
  return memory;
}
