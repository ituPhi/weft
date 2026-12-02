import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  link,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Requires Linux and Python 3.9+, but not Bubblewrap or a model credential.
const linux = { skip: process.platform !== "linux" && "requires Linux" };
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const launcher = "benchmarks.isolated.run";

async function fixture(t) {
  const scratch = await mkdtemp(join(tmpdir(), "weft-isolated-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const file = async (path, contents, mode = 0o600) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents, { mode });
  };
  const config = {
    project_snapshot: join(scratch, "snapshot"),
    history: join(scratch, "reviewed-history"),
    database: join(scratch, "graph.lbdb"),
    project: "/synthetic/weft-test",
    pi_release: join(scratch, "pi"),
    node_runtime: join(scratch, "node"),
    auth_file: join(scratch, "auth.json"),
  };
  const transcript = JSON.stringify({
    type: "session",
    version: 3,
    id: "synthetic",
    cwd: config.project,
    timestamp: "2026-01-01T00:00:00Z",
  });
  await file(join(config.project_snapshot, "README.md"), "Synthetic project\n");
  await file(join(config.history, "synthetic.jsonl"), `${transcript}\n`);
  await file(config.database, "synthetic graph marker");
  await file(config.auth_file, "{}\n");
  await file(
    join(config.pi_release, "node_modules/.bin/pi"),
    "#!/bin/sh\nexit 91\n",
    0o700,
  );
  await file(
    join(config.node_runtime, "bin/node"),
    "#!/bin/sh\nexit 92\n",
    0o700,
  );
  const home = join(scratch, "home");
  await file(join(home, ".ssh/id_test"), "synthetic host secret");
  const configPath = join(scratch, "config.json");
  const python = (args) => {
    const result = spawnSync("python3", ["-B", ...args], {
      cwd: scratch,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        OPENAI_API_KEY: "synthetic-host-key",
      },
      encoding: "utf8",
      timeout: 15000,
    });
    assert.ifError(result.error);
    return result;
  };
  const run = async (mode, output, { failProbe = false } = {}) => {
    await writeFile(configPath, JSON.stringify(config), {
      mode: 0o600,
    });
    return python([
      "-c",
      recordSandbox,
      failProbe ? "reject-probe" : "normal",
      repoRoot,
      launcher,
      mode,
      "--config",
      configPath,
      "--output",
      output,
      "--check",
    ]);
  };
  return { config, home, run, scratch };
}

// Exercise the released CLI up to its process boundary without depending on
// user namespaces, a real Pi runtime, or network access.
const recordSandbox = `
import json, os, runpy, shutil, subprocess, sys
from pathlib import Path

is_file = Path.is_file
Path.is_file = lambda path: str(path) == "/etc/ssl/certs/ca-certificates.crt" or is_file(path)
which = shutil.which
shutil.which = lambda name, *args, **kwargs: "/test/bwrap" if name == "bwrap" else which(name, *args, **kwargs)

def record(args, *unused, **kwargs):
    if os.path.basename(args[0]) != "bwrap":
        raise AssertionError(f"unexpected subprocess: {args!r}")
    print("MOUNT_COMMAND " + json.dumps([os.fspath(arg) for arg in args]))
    if fail_probe and kwargs.get("check"):
        raise subprocess.CalledProcessError(72, args)
    return subprocess.CompletedProcess(args, 0, stdout="", stderr="")

def record_pi(args, *unused, **kwargs):
    record(args, *unused, **kwargs)
    output = Path(args[args.index("--bind") + 1])
    tools = args[args.index("--tools") + 1].split(",")
    (output / "tools.json").write_text(json.dumps(sorted(tools)))
    return 0

subprocess.run = record
subprocess.call = record_pi
fail_probe = sys.argv[1] == "reject-probe"
sys.path.insert(0, sys.argv[2])
sys.argv = sys.argv[3:]
runpy.run_module(sys.argv[0], run_name="__main__", alter_sys=True)
`;

test("isolated launcher is available as a Python module", linux, () => {
  const result = spawnSync("python3", ["-E", "-B", "-m", launcher, "--help"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 15000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /\{control,treatment\}/);
});

function assertRejected(result, diagnostic) {
  assert.equal(result.signal, null);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, diagnostic);
  assert.doesNotMatch(result.stdout, /^MOUNT_COMMAND /m);
}

test(
  "isolated launcher refuses an existing output without touching it",
  linux,
  async (t) => {
    const { run, scratch } = await fixture(t);
    const output = join(scratch, "output");
    const marker = join(output, "keep");
    await mkdir(output);
    await writeFile(marker, "keep this\n");
    assertRejected(await run("control", output), /(?:output|exist|fresh)/i);
    assert.deepEqual(await readdir(output), ["keep"]);
    assert.equal(await readFile(marker, "utf8"), "keep this\n");
  },
);

test(
  "isolated launcher refuses a fresh output beneath a snapshot, including through aliases",
  linux,
  async (t) => {
    const { config, run, scratch } = await fixture(t);
    const alias = join(scratch, "alias");
    await symlink(config.project_snapshot, alias);
    for (const parent of [config.project_snapshot, alias]) {
      const output = join(parent, "output");
      assertRejected(
        await run("treatment", output),
        /(?:overlap|inside|contain|symlink)/i,
      );
      assert.deepEqual(await readdir(config.project_snapshot), ["README.md"]);
    }
  },
);

test(
  "isolated launcher rejects a database hard link in the control snapshot",
  linux,
  async (t) => {
    const { config, run, scratch } = await fixture(t);
    await link(config.database, join(config.project_snapshot, "secret.lbdb"));
    assertRejected(
      await run("control", join(scratch, "output")),
      /private file hard-linked/i,
    );
  },
);

function sandboxCommands(result) {
  const commands = result.stdout.match(/^MOUNT_COMMAND (.+)$/gm) ?? [];
  return commands.map((line) =>
    JSON.parse(line.slice("MOUNT_COMMAND ".length)),
  );
}

test(
  "a failed isolation probe does not launch Pi or leave reusable output",
  linux,
  async (t) => {
    const { run, scratch } = await fixture(t);
    const output = join(scratch, "output");
    const failed = await run("control", output, { failProbe: true });
    assert.equal(failed.signal, null);
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /exit (?:status )?72/);
    const commands = sandboxCommands(failed);
    assert.equal(commands.length, 1);
    assert.ok(!commands[0].includes("--tools"));
    assertRejected(await run("control", output), /output already exists/i);
  },
);

function bindMounts(args) {
  return args.flatMap((flag, index) =>
    /^--(?:(?:ro|dev)-)?bind(?:-try)?$/.test(flag)
      ? [{ flag, source: args[index + 1], target: args[index + 2] }]
      : [],
  );
}

function exposes(mounts, path) {
  return mounts.some(({ source }) => {
    const child = relative(source, path);
    return child !== ".." && !child.startsWith("../");
  });
}

test(
  "offline control and treatment isolate host secrets and differ by graph access",
  linux,
  async (t) => {
    const { config, home, run, scratch } = await fixture(t);
    for (const mode of ["control", "treatment"]) {
      const output = join(scratch, mode);
      const result = await run(mode, output);
      assert.equal(result.status, 0, result.stderr + result.stdout);
      const commands = sandboxCommands(result);
      for (const args of commands) {
        const mounts = bindMounts(args);
        assert.ok(
          args.includes("--unshare-all") || args.includes("--unshare-net"),
        );
        assert.ok(args.includes("--clearenv"));
        assert.ok(!args.includes("synthetic-host-key"));
        assert.ok(!exposes(mounts, join(home, ".ssh/id_test")));
        assert.ok(!exposes(mounts, join(scratch, "config.json")));
        assert.ok(!exposes(mounts, config.auth_file));
        assert.ok(
          mounts.some(
            ({ flag, source, target }) =>
              flag === "--ro-bind" &&
              source === config.project_snapshot &&
              target === config.project,
          ),
        );
        assert.ok(
          mounts.some(
            ({ flag, source }) =>
              flag === "--ro-bind" && source === config.history,
          ),
        );
        assert.equal(exposes(mounts, config.database), mode === "treatment");
        if (mode === "treatment") {
          assert.ok(
            mounts.some(
              ({ flag, source, target }) =>
                flag === "--ro-bind" &&
                source === config.database &&
                target === "/memory/experiment.lbdb",
            ),
          );
        }
      }
      const pi = commands.find((args) => args.includes("--tools"));
      assert.ok(
        pi,
        "preflight must invoke Pi to check the active tool registry",
      );
      assert.equal(
        pi[pi.indexOf("--tools") + 1].split(",").includes("weft_query"),
        mode === "treatment",
      );
      assert.equal(
        commands.some((args) =>
          args.some((arg) => arg.includes("MATCH (t:Takeaway)")),
        ),
        mode === "treatment",
      );
    }
  },
);
