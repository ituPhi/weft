"""Launch one reviewed, graph-only Pi benchmark arm inside Linux Bubblewrap."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Mapping, cast

from .bridge import ENDPOINTS, SEMANTIC_PI_ENDPOINTS, listeners

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
HOME = Path("/home/benchmark")
AGENT = HOME / ".pi/agent"
HISTORY = AGENT / "sessions/original-project"
DB = "/memory/experiment.lbdb"
SYSTEM = tuple(
    map(
        Path,
        ("/usr/bin", "/usr/lib", "/usr/lib64", "/usr/share", "/bin", "/lib", "/lib64"),
    )
)
CA = Path("/etc/ssl/certs/ca-certificates.crt")
WEFT = ("extensions", "lib", "dist", "node_modules", "package.json")
RESERVED = (
    tuple(
        map(
            Path,
            (
                "/output",
                "/opt",
                "/memory",
                "/relay",
                "/tmp",
                "/proc",
                "/dev",
                "/sys",
                "/run",
                "/etc",
                "/usr",
            ),
        )
    )
    + SYSTEM
    + (HOME,)
)
DIRECTORIES = ("project_snapshot", "history", "pi_release", "node_runtime")
FILES = ("database", "auth_file")
OPTIONAL = {"agent_context", "frontend_snapshot", "frontend_mount"}


class LauncherArgs(argparse.Namespace):
    arm: str
    config: Path
    output: Path
    check: bool
    question: str | None


def overlap(a: Path, b: Path) -> bool:
    return a.is_relative_to(b) or b.is_relative_to(a)


def absolute(value: object, key: str) -> Path:
    if not isinstance(value, str) or not Path(value).is_absolute():
        raise ValueError(f"{key} must be an absolute path")
    return Path(value)


def json_object(value: object) -> Mapping[str, object] | None:
    # JSON objects have string keys; their values are still untrusted.
    return cast(Mapping[str, object], value) if isinstance(value, dict) else None


def private_path(path: Path) -> None:
    if overlap(path, ROOT) and not path.is_relative_to(ROOT / ".local"):
        raise ValueError(f"private path overlaps the Weft checkout: {path}")
    if any(overlap(path, mount.resolve()) for mount in (*SYSTEM, CA) if mount.exists()):
        raise ValueError(f"private path overlaps a system bind: {path}")


def safe_tree(path: Path, mounts: list[Path], hidden: set[tuple[int, int]]) -> None:
    """Recursive binds must not import nested mounts or host device/socket files."""
    if any(mount != path and mount.is_relative_to(path) for mount in mounts):
        raise ValueError(f"nested mount under input: {path}")

    def fail(error: OSError) -> None:
        raise error

    for directory, dirs, files in os.walk(path, onerror=fail):
        for name in dirs + files:
            item = Path(directory) / name
            info = item.lstat()
            if not any(
                test(info.st_mode)
                for test in (stat.S_ISDIR, stat.S_ISREG, stat.S_ISLNK)
            ):
                raise ValueError(f"special file in mounted input: {item}")
            if (info.st_dev, info.st_ino) in hidden:
                raise ValueError(f"private file hard-linked into mounted input: {item}")


def read_mounts() -> list[Path]:
    return [
        Path(re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), line.split()[4]))
        for line in Path("/proc/self/mountinfo").read_text().splitlines()
    ]


def load(args: LauncherArgs) -> tuple[dict[str, Path], dict[str, Path], Path]:
    config = args.config.resolve(strict=True)
    private_path(config)
    if not config.is_file():
        raise ValueError("config must be a regular file")
    raw = json_object(json.loads(config.read_text()))
    required = set(DIRECTORIES + FILES + ("project",))
    if raw is None or not required <= raw.keys() <= required | OPTIONAL:
        raise ValueError(
            "config requires project, "
            + ", ".join(DIRECTORIES + FILES)
            + "; optional: "
            + ", ".join(sorted(OPTIONAL))
        )
    if ("frontend_snapshot" in raw) != ("frontend_mount" in raw):
        raise ValueError(
            "frontend_snapshot and frontend_mount must be supplied together"
        )

    inputs = {"config": config}
    for key in DIRECTORIES + FILES + ("frontend_snapshot", "agent_context"):
        if key not in raw:
            continue
        path = absolute(raw[key], key).resolve(strict=True)
        private_path(path)
        is_dir = key in DIRECTORIES or key == "frontend_snapshot"
        if not (path.is_dir() if is_dir else path.is_file()):
            raise ValueError(f"{key} has the wrong file type")
        if any(overlap(path, other) for other in inputs.values()):
            raise ValueError(f"{key} overlaps another input")
        inputs[key] = path

    targets: dict[str, Path] = {}
    for key in ("project", "frontend_mount"):
        if key not in raw:
            continue
        path = absolute(raw[key], key)
        if str(path) != raw[key] or ".." in path.parts or path.anchor != "/":
            raise ValueError(f"{key} must be a normalized sandbox path")
        if any(overlap(path, other) for other in (*RESERVED, *targets.values())):
            raise ValueError(f"{key} overlaps a sandbox mount")
        if any(overlap(path, source) for source in (ROOT, *inputs.values())):
            raise ValueError(
                f"{key} overlaps a private host input or the Weft checkout"
            )
        targets[key] = path

    requested = args.output.absolute()
    if requested.name in ("", ".."):
        raise ValueError("output must name a fresh directory")
    output = requested.parent.resolve(strict=True) / requested.name
    private_path(output)
    if any(overlap(output, path) for path in (*inputs.values(), *targets.values())):
        raise ValueError("output overlaps an input or sandbox project mount")
    if output.exists() or output.is_symlink():
        raise ValueError("output already exists; use a fresh directory")

    hidden_paths = [config, inputs["auth_file"], inputs["database"]]
    if "agent_context" in inputs:
        hidden_paths.append(inputs["agent_context"])
    hidden = {(info.st_dev, info.st_ino) for info in (p.stat() for p in hidden_paths)}
    if len(hidden) != len(hidden_paths):
        raise ValueError("private input files must not be hard-linked to one another")
    mounts = read_mounts()
    for item in SYSTEM:
        if (
            item.is_dir()
            and not item.is_symlink()
            and any(mount != item and mount.is_relative_to(item) for mount in mounts)
        ):
            raise ValueError(f"nested mount under system bind: {item}")
    for path in inputs.values():
        if path.is_dir():
            safe_tree(path, mounts, hidden)
    if args.arm == "treatment":
        for name in WEFT:
            path = ROOT / name
            if not path.exists() or path.resolve() != path:
                raise ValueError(
                    f"missing or redirected Weft runtime component: {path}"
                )
            if path.is_dir():
                safe_tree(path, mounts, hidden)

    runtime = (
        (inputs["pi_release"], "node_modules/.bin/pi"),
        (inputs["node_runtime"], "bin/node"),
    )
    for base, entry in runtime:
        if not (base / entry).resolve().is_relative_to(base) or not os.access(
            base / entry, os.X_OK
        ):
            raise ValueError(f"runtime must contain executable {entry} inside its tree")
    return inputs, targets, output


def sandbox_base() -> list[str]:
    """Common closed network namespace and read-only system mounts."""
    bwrap = shutil.which("bwrap", path="/usr/bin:/bin")
    if not bwrap or not CA.is_file():
        raise ValueError("requires system Bubblewrap and the system CA bundle")
    # The relay binds port 443 in this network namespace. Do not ask bwrap
    # to enter a second user namespace (as --disable-userns does in 0.9).
    cmd = [
        bwrap,
        "--unshare-all",
        "--unshare-user",
        "--uid",
        "0",
        "--gid",
        "0",
        "--die-with-parent",
        "--new-session",
        "--clearenv",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--tmpfs",
        "/tmp",
    ]

    def ro(source: Path, dest: Path | str) -> None:
        cmd.extend(("--ro-bind", str(source), str(dest)))

    for item in SYSTEM:
        if item.is_symlink():
            cmd.extend(("--symlink", os.readlink(item), str(item)))
        elif item.exists():
            ro(item, item)
    ro(CA, CA)
    return cmd


def sandbox(
    args: LauncherArgs,
    inputs: Mapping[str, Path],
    targets: Mapping[str, Path],
    output: Path,
) -> tuple[list[str], list[str], list[str]]:
    cmd = sandbox_base()

    def ro(source: Path, dest: Path | str) -> None:
        cmd.extend(("--ro-bind", str(source), str(dest)))

    ro(inputs["pi_release"], "/opt/pi")
    ro(inputs["node_runtime"], "/opt/node")
    ro(inputs["project_snapshot"], targets["project"])
    ro(inputs["history"], HISTORY)
    if "frontend_mount" in targets:
        ro(inputs["frontend_snapshot"], targets["frontend_mount"])
    if "agent_context" in inputs:
        ro(inputs["agent_context"], AGENT / "AGENTS.md")
    ro(HERE / "registry.ts", "/opt/registry.ts")
    cmd.extend(("--bind", str(output), "/output", "--chdir", str(targets["project"])))

    if args.arm == "treatment":
        for item in WEFT:
            ro(ROOT / item, "/opt/weft/" + item)
        ro(inputs["database"], DB)
        cmd.extend(
            (
                "--setenv",
                "WEFT_DB_PATH",
                DB,
                "--setenv",
                "WEFT_PROJECT",
                str(targets["project"]),
            )
        )
    return configure_pi(cmd, args.arm == "treatment")


def configure_pi(
    cmd: list[str], treatment: bool, *, semantic_search: bool = False
) -> tuple[list[str], list[str], list[str]]:
    tools = ["read", "bash", "edit", "write", "codemode"]
    env = {
        "HOME": str(HOME),
        "USER": "benchmark",
        "PATH": "/opt/node/bin:/usr/bin:/bin",
        "LANG": "C.UTF-8",
        "TERM": "xterm-256color",
        "PI_CODING_AGENT_DIR": str(AGENT),
        "PI_OFFLINE": "1",
        "WEFT_CAPTURE": "0",
        "WEFT_SEMANTIC_SEARCH": "1" if treatment and semantic_search else "0",
        "REGISTRY_FILE": "/output/tools.json",
    }
    pi = [
        "/opt/pi/node_modules/.bin/pi",
        "--offline",
        "--no-mcp",
        "--no-extensions",
        "--no-skills",
        "--no-prompt-templates",
        "-e",
        "builtin:codemode",
        "-e",
        "/opt/registry.ts",
        "--session-dir",
        "/output/sessions",
        "--model",
        "openai-codex/gpt-6.2-sol",
        "--thinking",
        "medium",
    ]
    if treatment:
        pi.extend(
            (
                "-e",
                "/opt/weft/extensions/weft-mem.ts",
                "--skill",
                "/opt/weft/extensions/skills/weft-memory/SKILL.md",
            )
        )
        tools.append("weft_query")
    env["EXPECTED_TOOLS"] = ",".join(sorted(tools))
    pi.extend(("--tools", ",".join(tools)))
    for key, value in env.items():
        cmd.extend(("--setenv", key, value))
    return cmd, pi, sorted(tools)


def verify(
    args: LauncherArgs,
    cmd: list[str],
    pi: list[str],
    inputs: Mapping[str, Path],
    targets: Mapping[str, Path],
    output: Path,
) -> int:
    marker = output / "isolation.marker"
    marker.write_text("private benchmark output\n")
    script = """
        set -eu
        test -r /output/isolation.marker
        test -r .; test ! -w .
        test -r "$1"; test ! -w "$1"
        test ! -e /relay; test ! -e /run; test ! -e /sys
        test ! -e "$2/auth.json"
        test "$(grep -c ':' /proc/net/dev)" -eq 1
        grep -q '^ *lo:' /proc/net/dev
        if [ "$3" != - ]; then test -r "$3"; test ! -w "$3"; fi
        shift 3
        for host_path in "$@"; do test ! -e "$host_path"; done
    """
    subprocess.run(
        cmd
        + [
            "/bin/sh",
            "-c",
            script,
            "check",
            str(HISTORY),
            str(AGENT),
            str(targets.get("frontend_mount", "-")),
            str(ROOT),
            str(output),
            *map(str, inputs.values()),
        ],
        check=True,
        stdin=subprocess.DEVNULL,
    )
    if args.arm == "treatment":
        query = """
            import {queryWeft} from "/opt/weft/extensions/weft-query.mjs";
            console.log(await queryWeft("MATCH (t:Takeaway) RETURN count(t) AS n", process.cwd()));
        """
        subprocess.run(cmd + ["node", "--input-type=module", "-e", query], check=True)
    else:
        subprocess.run(
            cmd + ["/bin/sh", "-ec", f"test ! -e {DB} && test ! -e /opt/weft"],
            check=True,
        )
    return subprocess.call(cmd + pi + ["--print"], stdin=subprocess.DEVNULL)


def registry_matches(output: Path, tools: list[str]) -> bool:
    # Do not follow sandbox-controlled links or block on a named pipe.
    fd = os.open(output / "tools.json", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as record:
        if not stat.S_ISREG(os.fstat(record.fileno()).st_mode):
            return False
        try:
            decoded: object = json.loads(record.read(4096))
            return decoded == tools
        except ValueError:
            return False


def launch(
    args: LauncherArgs,
    cmd: list[str],
    pi: list[str],
    auth_path: Path,
    output: Path,
    tools: list[str],
    *,
    embedding_key: Path | None = None,
) -> int:
    endpoints = ENDPOINTS
    bridge_args: list[str] = []
    if embedding_key is not None:
        if not embedding_key.is_file() or embedding_key.stat().st_mode & 0o077:
            raise ValueError("Semantic Pi needs a private (0600) API key file")
        cmd += ["--ro-bind", str(embedding_key), "/run-auth/key"]
        endpoints = SEMANTIC_PI_ENDPOINTS
        bridge_args = ["--codex-with-embeddings"]
        pi = [
            "/bin/sh",
            "-eu",
            "-c",
            'OPENAI_API_KEY=$(/bin/cat /run-auth/key); test -n "$OPENAI_API_KEY"; '
            'export OPENAI_API_KEY; exec "$@"',
            "pi-embedding-auth",
            *pi,
        ]
    data = json_object(json.loads(auth_path.read_text()))
    codex = json_object(data.get("openai-codex")) if data is not None else None
    if codex is None or codex.get("type") != "oauth":
        raise ValueError("auth_file must contain a Pi openai-codex OAuth entry")
    with tempfile.TemporaryDirectory(prefix="weft-relay-", dir="/tmp") as temp_dir:
        directory = Path(temp_dir)
        with (
            (directory / "hosts").open("w+") as hosts,
            tempfile.TemporaryFile() as auth,
        ):
            hosts.write(
                "127.0.0.1 localhost\n"
                + "".join(f"{ip} {host}\n" for host, ip in endpoints.items())
            )
            hosts.seek(0)
            auth.write(json.dumps({"openai-codex": codex}).encode())
            auth.seek(0)
            # Only the sockets are shared. Auth is copied to writable private
            # sandbox storage so refresh never touches the original file.
            sockets = directory / "sockets"
            sockets.mkdir()
            cmd += [
                "--ro-bind",
                str(sockets),
                "/relay",
                "--ro-bind",
                str(HERE / "bridge.py"),
                "/opt/bridge.py",
                "--ro-bind",
                hosts.name,
                "/etc/hosts",
                "--perms",
                "0600",
                "--file",
                str(auth.fileno()),
                str(AGENT / "auth.json"),
                "--cap-add",
                "CAP_NET_BIND_SERVICE",
                "/usr/bin/python3",
                "-I",
                "/opt/bridge.py",
                *bridge_args,
            ]
            question = args.question
            if question is None and not sys.stdin.isatty():
                raise ValueError(
                    "without --question an interactive terminal is required"
                )
            with listeners(
                sockets,
                endpoints=endpoints,
                verified=lambda: registry_matches(output, tools),
            ):
                return subprocess.run(
                    cmd + pi + (["--print"] if question is not None else []),
                    check=False,
                    input=question,
                    text=True,
                    pass_fds=(auth.fileno(),),
                ).returncode


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("arm", choices=("control", "treatment"))
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--check",
        action="store_true",
        help="offline preflight; no auth or provider relay",
    )
    mode.add_argument(
        "--question", help="run a single printed turn instead of interactive Pi"
    )
    args = parser.parse_args(namespace=LauncherArgs())
    if args.question is not None and not args.question.strip():
        parser.error("--question must not be empty")
    os.umask(0o077)
    try:
        inputs, targets, output = load(args)
        cmd, pi, tools = sandbox(args, inputs, targets, output)
        output.mkdir(mode=0o700)
        (output / "sessions").mkdir()
        if args.check:
            status = verify(args, cmd, pi, inputs, targets, output)
        else:
            status = launch(args, cmd, pi, inputs["auth_file"], output, tools)
        if status:
            return status if status > 0 else 128 - status
        if not registry_matches(output, tools):
            raise ValueError("Pi active tools did not match the arm allowlist")
        if args.check:
            print(f"{args.arm} offline isolation and tool checks passed")
        return 0
    except subprocess.CalledProcessError as error:
        parser.exit(
            1, f"isolation: offline preflight failed (exit {error.returncode})\n"
        )
    except (OSError, ValueError) as error:
        parser.exit(1, f"isolation: {error}\n")


if __name__ == "__main__":
    sys.exit(main())
