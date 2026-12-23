import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../scripts/weft.mjs", import.meta.url));

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "weft-catalog-cli-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    PI_CODING_AGENT_DIR: join(home, "profile"),
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_CACHE_HOME: join(home, "cache"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const cwd = join(home, "personal");
  await mkdir(cwd);
  function run(args, input) {
    return spawnSync(process.execPath, [cli, "sessions", ...args], {
      cwd,
      env,
      encoding: "utf8",
      input,
    });
  }
  function ok(args, input) {
    const result = run(args, input);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const rpc = (body) => ok(["rpc"], JSON.stringify(body));
  return { home, env, cwd, run, ok, rpc };
}

async function source(env, cwd, id) {
  const bucket = join(
    env.PI_CODING_AGENT_DIR,
    "sessions",
    `--${cwd.slice(1).replaceAll("/", "-")}--`,
  );
  await mkdir(bucket, { recursive: true });
  const path = join(bucket, "history.jsonl");
  const timestamp = "2026-02-01T00:00:00Z";
  const lines = [
    { type: "session", version: 3, cwd, id, timestamp },
    {
      type: "message",
      id: "u",
      parentId: null,
      timestamp,
      message: { role: "user", content: "Which draft?" },
    },
    {
      type: "message",
      id: "a",
      parentId: "u",
      timestamp,
      message: { role: "assistant", content: "Keep the Juniper draft." },
    },
  ];
  await writeFile(
    path,
    `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
  );
  return path;
}

test("only approved real directories are grouped, and only by verified Git membership", async (t) => {
  const { home, env, cwd, run, ok, rpc } = await fixture(t);
  const linked = join(home, "topic");
  const other = join(home, "other");
  const git = (...args) =>
    execFileSync("git", args, { cwd, env, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--allow-empty",
    "-qm",
    "fixture",
  );
  git("worktree", "add", "-qb", "topic", linked);
  git("init", "-q", other);
  const alias = join(home, "alias");
  await symlink(cwd, alias);
  for (const path of [alias, join(home, "missing"), join(cwd, ".git", "HEAD")])
    assert.equal(run(["allow", path]).status, 1);
  assert.deepEqual(rpc({ op: "scopes" }), { scopes: [] });
  const main = { project: cwd, cwd };
  assert.deepEqual(ok(["allow", "."]).scopes, [main]);
  await source(env, cwd, "main");
  await source(env, linked, "topic");
  await source(env, other, "separate");
  assert.equal(ok(["list", "--all"]).total, 1);
  ok(["allow", linked]);
  ok(["allow", other]);
  env.GIT_DIR = join(cwd, ".git");
  assert.deepEqual(rpc({ op: "scopes" }).scopes, [
    main,
    { project: cwd, cwd: linked },
    { project: other, cwd: other },
  ]);
  const listed = ok(["list"]);
  assert.deepEqual(listed.rows.map((row) => row.id).sort(), ["main", "topic"]);
  assert.equal(ok(["list", "--cwd", cwd]).total, 1);
  await rm(linked, { recursive: true });
  assert.deepEqual(ok(["scopes"]).scopes[1], { project: linked, cwd: linked });
  assert.equal(ok(["revoke", linked]).scopes.length, 2);
  env.PI_CODING_AGENT_SESSION_DIR = join(home, "different-profile");
  assert.deepEqual(rpc({ op: "scopes" }), { scopes: [] });
  delete env.PI_CODING_AGENT_SESSION_DIR;
  delete env.PI_CODING_AGENT_DIR;
  assert.equal(run(["scopes"]).status, 1);
});

test("CLI and stdin share search refs; cache deletion never touches sessions", async (t) => {
  const { home, env, cwd, ok, rpc, run } = await fixture(t);
  const path = await source(env, cwd, "local");
  const original = await readFile(path);
  const other = join(home, "other");
  await mkdir(other);
  await source(env, other, "elsewhere");
  ok(["allow", cwd]);
  ok(["refresh"]);
  assert.equal(rpc({ op: "search" }).total, 1);
  ok(["allow", other]);
  assert.equal(ok(["list"]).total, 1);
  assert.equal(ok(["list", "--all"]).total, 2);
  const query = '"Juniper draft"';
  const result = rpc({ op: "search", query, role: "assistant", cwd });
  assert.equal(result.total, 1);
  assert.equal(result.coverage.indexed, 2);
  const { ref, id } = result.rows[0];
  for (const scope of [{ cwd: other }, { project: other }]) {
    const blocked = run(
      ["rpc"],
      JSON.stringify({ op: "context", ref, query, ...scope }),
    );
    assert.equal(blocked.status, 1);
    assert.equal(blocked.stdout, "");
  }
  assert.equal(id, "local");
  assert.equal(
    ok(["search", query, "--role", "assistant", "--cwd", cwd]).rows[0].ref,
    ref,
  );
  const context = ok([
    "show",
    ref,
    "--query",
    query,
    "--role",
    "assistant",
    "--cwd",
    cwd,
    "--hit",
    "0",
  ]);
  assert.deepEqual(
    context,
    rpc({ op: "context", ref, query, role: "assistant", cwd, hit: 0 }),
  );
  assert.equal(context.messages.find((m) => m.match).id, "a");
  assert.deepEqual(rpc({ op: "resolve", ref }), { id, path, cwd });

  const config = join(env.XDG_CONFIG_HOME, "weft", "session-catalog");
  const cache = join(env.XDG_CACHE_HOME, "weft", "session-catalog");
  const file = join(config, (await readdir(config))[0]);
  const dir = join(cache, (await readdir(cache))[0]);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  ok(["clear-cache"]);
  assert.deepEqual(await readdir(cache), []);
  assert.equal(ok(["list"]).total, 1);
  ok(["revoke", cwd]);
  assert.deepEqual(await readdir(cache), []);
  assert.equal(run(["resolve", ref]).status, 1);
  assert.deepEqual(await readFile(path), original);
});

test("RPC rejects scope changes, arbitrary paths and malformed requests without echoing input", async (t) => {
  const { cwd, env, ok, run } = await fixture(t);
  await source(env, cwd, "local");
  ok(["allow", cwd]);
  const secret = "/private/never-print-this";
  for (const req of [
    { op: "allow", cwd: secret },
    { op: "clear-cache" },
    { op: "scopes", root: secret },
    { op: "search", query: secret, cacheDir: secret },
    { op: "search", query: secret, scopes: [] },
    { op: "search", query: secret, since: "yesterday" },
    { op: "search", query: secret, limit: 0 },
    { op: "search", cwd: secret },
    { op: "search", project: secret },
    { op: "search", query: secret, role: "tool" },
    { op: "context", hit: -1, ref: secret },
    { op: "resolve", path: secret },
    { op: "resolve", ref: secret },
    null,
  ]) {
    const result = run(["rpc"], JSON.stringify(req));
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr && !result.stderr.includes(secret));
    assert.ok(!result.stderr.includes(cwd));
  }
  for (const input of [secret, secret.repeat(4096)]) {
    const result = run(["rpc"], input);
    assert.equal(result.status, 1);
    assert.ok(!result.stderr.includes(secret));
  }
  assert.deepEqual(ok(["scopes"]).scopes, [{ project: cwd, cwd }]);
});
