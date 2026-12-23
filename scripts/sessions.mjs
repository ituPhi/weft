import { spawnSync } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import {
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { catalog } from "../lib/catalog.mjs";

const usage = `Usage: weft sessions allow <checkout> | scopes | revoke <checkout> | clear-cache
       weft sessions list [filters] [--offset N] [--limit N]
       weft sessions search <query> [filters] [--offset N] [--limit N]
       weft sessions show <ref> [--query TEXT] [filters] [--hit N]
       weft sessions resolve <ref> | refresh | rpc

Set PI_CODING_AGENT_DIR to your absolute personal Pi profile directory.
Allow only exact checkouts whose searchable text may persist locally.
Revoke clears this profile's cache; clear-cache keeps approvals and sessions.
Scope: current approved project, --project PATH, --cwd PATH or --all.
Filters: scope, --role user|assistant, --since ISO, --until ISO.
Use a search row's ref for show (zero-based hit) or resolve. Repeat the
query and filters for show. JSON output; rpc reads one JSON request on stdin.
See docs/session-catalog.md.`;

class SessionError extends Error {}
function requireValid(
  ok,
  message = "Invalid request. See weft sessions --help.",
) {
  if (!ok) throw new SessionError(message);
}

function locations() {
  const {
    PI_CODING_AGENT_DIR: profile,
    PI_CODING_AGENT_SESSION_DIR: override,
    XDG_CONFIG_HOME,
    XDG_CACHE_HOME,
  } = process.env;
  requireValid(
    isAbsolute(override ?? profile ?? ""),
    "Set PI_CODING_AGENT_DIR to an absolute personal Pi profile directory.",
  );
  const root =
    override === undefined ? resolve(profile, "sessions") : resolve(override);
  const key = hash("sha256", root);
  const directory = (xdg, fallback) =>
    join(
      isAbsolute(xdg ?? "") ? xdg : join(homedir(), fallback),
      "weft",
      "session-catalog",
    );
  const configDir = directory(XDG_CONFIG_HOME, ".config");
  const cacheDir = join(directory(XDG_CACHE_HOME, ".cache"), key);
  return { root, configDir, file: join(configDir, `${key}.json`), cacheDir };
}

async function privateDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  requireValid(
    info.isDirectory() &&
      !(info.mode & 0o077) &&
      info.uid === process.getuid() &&
      (await realpath(path)) === path,
    "Catalog storage must be private and not symlinked.",
  );
}

async function approvals({ configDir, file }) {
  await privateDirectory(configDir);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return [];
  requireValid(
    info.isFile() && !(info.mode & 0o077) && info.uid === process.getuid(),
  );
  const dirs = JSON.parse(await readFile(file, "utf8"));
  requireValid(
    Array.isArray(dirs) &&
      dirs.every(
        (cwd) =>
          typeof cwd === "string" && isAbsolute(cwd) && resolve(cwd) === cwd,
      ),
  );
  return dirs;
}

async function save(file, dirs) {
  const tmp = `${file}.${randomUUID()}`;
  await writeFile(tmp, JSON.stringify(dirs), { flag: "wx", mode: 0o600 });
  await rename(tmp, file);
}

// Never let a caller's GIT_DIR, GIT_WORK_TREE or injected configuration
// group unrelated folders. A common dir is not itself an approved checkout.
function git(cwd, ...args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" },
  });
  return result.status === 0 ? result.stdout : "";
}

async function grouped(dirs) {
  const projects = new Map();
  const scopes = [];
  for (const cwd of dirs) {
    const output = git(
      cwd,
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    );
    let project = cwd;
    if (
      output &&
      git(cwd, "worktree", "list", "--porcelain", "-z")
        .split("\0")
        .includes(`worktree ${cwd}`)
    ) {
      const common = await realpath(output.slice(0, -1));
      if (!projects.has(common)) projects.set(common, cwd);
      project = projects.get(common);
    }
    scopes.push({ project, cwd });
  }
  return scopes;
}

const filters = ["project", "cwd", "role", "since", "until", "query"];
const fields = {
  scopes: [],
  search: [...filters, "limit", "offset"],
  context: [...filters, "ref", "hit"],
  resolve: ["ref"],
  refresh: [],
};
const numbers = ["limit", "offset", "hit"];

function validate(req, scopes) {
  requireValid(
    req &&
      typeof req === "object" &&
      typeof req.op === "string" &&
      Object.hasOwn(fields, req.op),
  );
  for (const [key, value] of Object.entries(req)) {
    if (key === "op") continue;
    requireValid(fields[req.op].includes(key));
    if (numbers.includes(key)) {
      requireValid(
        Number.isSafeInteger(value) && value >= (key === "limit" ? 1 : 0),
      );
    } else {
      requireValid(typeof value === "string");
      if (key === "role")
        requireValid(value === "user" || value === "assistant");
      if (key === "since" || key === "until")
        requireValid(
          /^\d{4}-\d\d-\d\d(?:T.*)?$/.test(value) &&
            Number.isFinite(Date.parse(value)),
        );
    }
  }
  if (req.op === "context" || req.op === "resolve") requireValid(req.ref);
  if (req.cwd !== undefined || req.project !== undefined)
    requireValid(
      scopes.some(
        ({ cwd, project }) =>
          (req.cwd === undefined || req.cwd === cwd) &&
          (req.project === undefined || req.project === project),
      ),
      "Unknown or unapproved scope. Run weft sessions scopes.",
    );
}

async function readRpc() {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    requireValid(bytes <= 65536);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new SessionError("Invalid JSON request.");
  }
}

function cliRequest(command, args, scopes) {
  const op =
    command === "list" ? "search" : command === "show" ? "context" : command;
  requireValid(command !== "context" && Object.hasOwn(fields, op));
  const options = {};
  for (const name of fields[op]) {
    if (name !== "ref" && (name !== "query" || op === "context"))
      options[name] = { type: "string" };
  }
  if (options.project) options.all = { type: "boolean" };
  // A base64url reference may begin with a dash. Consume it as data.
  const ref = fields[op].includes("ref") ? args.shift() : undefined;
  const { values, positionals } = parseArgs({
    args,
    options,
    allowPositionals: true,
  });
  const { all, ...req } = values;
  req.op = op;
  if (command === "search") req.query = positionals.shift();
  if (ref !== undefined) req.ref = ref;
  requireValid(!positionals.length);
  for (const name of numbers) {
    if (req[name] !== undefined) {
      requireValid(/^\d+$/.test(req[name]));
      req[name] = Number(req[name]);
    }
  }
  if (options.project) {
    requireValid(!all || (req.project === undefined && req.cwd === undefined));
    if (!all && req.project === undefined && req.cwd === undefined) {
      req.project = scopes.find(({ cwd }) => cwd === process.cwd())?.project;
      requireValid(
        req.project,
        "Select an approved --project, --cwd or --all. Run weft sessions scopes.",
      );
    }
  }
  return req;
}

async function clearCache({ cacheDir }) {
  await privateDirectory(cacheDir);
  await rm(cacheDir, { recursive: true, force: true });
}

async function run(command, args) {
  const paths = locations();
  const rpc = command === "rpc";
  if (rpc || command === "clear-cache") requireValid(!args.length);
  const request = rpc ? await readRpc() : undefined;
  if (command === "clear-cache") {
    await clearCache(paths);
    return { cleared: true };
  }

  const dirs = await approvals(paths);
  if (command === "allow" || command === "revoke") {
    requireValid(args.length === 1 && args[0] && !args[0].startsWith("-"));
    const cwd = resolve(args[0]);
    if (command === "allow") {
      requireValid(
        lstatSync(cwd, { throwIfNoEntry: false })?.isDirectory() &&
          (await realpath(cwd)) === cwd,
        "Select an existing directory by its real path.",
      );
      if (!dirs.includes(cwd)) {
        dirs.push(cwd);
        await save(paths.file, dirs);
      }
      return {
        scopes: await grouped(dirs),
        notice:
          "Searchable text may persist locally. Run weft sessions clear-cache to remove cached text.",
      };
    }
    requireValid(
      dirs.includes(cwd),
      "Unknown checkout. Run weft sessions scopes.",
    );
    dirs.splice(dirs.indexOf(cwd), 1);
    await save(paths.file, dirs);
    await clearCache(paths);
    return { scopes: await grouped(dirs), cleared: true };
  }

  const scopes = await grouped(dirs);
  const req = rpc ? request : cliRequest(command, args, scopes);
  validate(req, scopes);
  if (req.op === "scopes") return { scopes };
  requireValid(
    scopes.length,
    "No approved checkouts. Run weft sessions allow <checkout>.",
  );
  await privateDirectory(paths.cacheDir);
  try {
    return await catalog(req, {
      root: paths.root,
      scopes,
      cacheDir: paths.cacheDir,
    });
  } catch {
    if (req.ref)
      throw new SessionError(
        "Session or hit unavailable, changed or ambiguous. Search again.",
      );
    throw new SessionError("Catalog request failed. Check scopes and refresh.");
  }
}

export async function sessions([command, ...args]) {
  if (command === undefined || command === "--help") {
    console.log(usage);
    return;
  }
  try {
    console.log(JSON.stringify(await run(command, args)));
  } catch (error) {
    // Neither parser errors nor underlying filesystem/catalog errors are safe
    // to print: they may contain a search query, source path or transcript.
    console.error(
      "weft sessions:",
      error instanceof SessionError
        ? error.message
        : "Check arguments and private storage. See weft sessions --help.",
    );
    process.exitCode = 1;
  }
}
