import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, dirname, extname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

// Origins describe this checkout's declared direct parent, not the first author
// in a chain of forks. Never open a parent outside the selected session bucket.
export async function branchOrigins(file, header, branch) {
  const all = (origin) => new Map(branch.map((entry) => [entry.id, origin]));
  if (!Object.hasOwn(header, "parentSession")) return all("new");
  if (typeof header.parentSession !== "string" || !header.parentSession)
    return all("unknown");
  const bucket = dirname(await realpath(file));
  const path = resolve(bucket, header.parentSession);
  if (
    dirname(path) !== bucket ||
    extname(path) !== ".jsonl" ||
    basename(path) === basename(file)
  )
    return all("unknown");
  try {
    if (!(await lstat(path)).isFile()) return all("unknown");
    const [parent, ...entries] = (await readFile(path, "utf8"))
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    if (
      parent.type !== "session" ||
      ![2, 3].includes(parent.version) ||
      !parent.id ||
      parent.id === header.id ||
      parent.cwd !== header.cwd
    )
      return all("unknown");
    // Index every parent branch: the parent may have switched leaves since the fork.
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    if (
      byId.size !== entries.length ||
      entries.some((entry) => typeof entry.id !== "string")
    )
      return all("unknown");
    const origins = new Map();
    let sharedPrefix = true;
    for (const entry of branch) {
      if (!byId.has(entry.id)) sharedPrefix = false;
      else if (!sharedPrefix || !isDeepStrictEqual(entry, byId.get(entry.id)))
        return all("unknown");
      origins.set(entry.id, sharedPrefix ? "inherited" : "new");
    }
    return origins;
  } catch (error) {
    // A historical import may have kept the child but not its parent. This
    // is different from finding a parent whose identity or contents disagree.
    if (error.code === "ENOENT") return undefined;
    if (
      error instanceof SyntaxError ||
      error instanceof TypeError ||
      ["EACCES", "EPERM"].includes(error.code)
    )
      return all("unknown");
    throw error;
  }
}
