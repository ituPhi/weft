"""One fresh, repo-backed trial; shared mounts and evidence regardless of harness."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from . import fixture, opencode
from .bridge import API_ENDPOINTS, listeners
from .run import (
    AGENT,
    HERE,
    HISTORY,
    RESERVED,
    SYSTEM,
    WEFT,
    LauncherArgs,
    configure_pi,
    launch,
    overlap,
    private_path,
    read_mounts,
    registry_matches,
    safe_tree,
    sandbox_base,
)


def digest(path: Path) -> str:
    h = hashlib.sha256()
    items = sorted(path.rglob("*")) if path.is_dir() else [path]
    for item in items:
        h.update(os.fsencode(str(item.relative_to(path))) + b"\0")
        if item.is_symlink():
            h.update(b"L" + os.fsencode(os.readlink(item)))
        elif item.is_file():
            content = hashlib.sha256()
            with item.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1 << 20), b""):
                    content.update(chunk)
            h.update(b"F" + content.digest())
        else:
            h.update(b"D")
    return h.hexdigest()


def validate(
    inputs: dict[str, Path], project: Path, output: Path, root: Path | None
) -> None:
    if (
        not project.is_absolute()
        or ".." in project.parts
        or any(overlap(project, p) for p in (*RESERVED, Path("/run-auth")))
    ):
        raise ValueError("project must be a separate absolute sandbox path")
    if output.exists() or output.is_symlink():
        raise ValueError("output already exists")
    private_path(output)
    hidden: set[tuple[int, int]] = set()
    mounts = read_mounts()
    for key, path in inputs.items():
        private_path(path)
        if (
            overlap(path, output)
            or overlap(path, project)
            or any(overlap(path, v) for k, v in inputs.items() if k != key)
        ):
            raise ValueError(f"{key} overlaps another input, output or sandbox mount")
        if key in ("database", "auth_file", "embedding_key"):
            st = path.stat()
            identity = (st.st_dev, st.st_ino)
            if identity in hidden:
                raise ValueError("credentials and database must be separate files")
            hidden.add(identity)
    for key, entry in (
        ("node_runtime", "bin/node"),
        ("pi_release", "node_modules/.bin/pi"),
        ("opencode_binary", ""),
    ):
        if key in inputs:
            binary = (inputs[key] / entry).resolve(strict=True)
            if (
                not binary.is_relative_to(inputs[key])
                or not binary.is_file()
                or not os.access(binary, os.X_OK)
            ):
                raise ValueError(
                    f"{key} must contain a self-contained executable: {entry}"
                )
    # Legacy catalogs name a private history tree. Never bind it; reject aliases
    # of its files in trees that we do bind.
    if "history" in inputs:
        for entry in inputs["history"].rglob("*"):
            if entry.is_file():
                info = entry.stat()
                hidden.add((info.st_dev, info.st_ino))
    for path in inputs.values():
        if path.is_dir() and path != inputs.get("history"):
            safe_tree(path, mounts, hidden)
    for p in SYSTEM:
        if (
            p.is_dir()
            and not p.is_symlink()
            and any(m != p and m.is_relative_to(p) for m in mounts)
        ):
            raise ValueError(f"nested mount under system bind: {p}")
    if (inputs["project_snapshot"] / "reviewed-history").is_symlink() or (
        inputs["project_snapshot"] / "reviewed-history"
    ).exists():
        raise ValueError("reviewed-history is reserved in the sandbox checkout")
    tree = inputs["project_snapshot"]
    for entry in tree.rglob("*"):
        if entry.is_symlink() and (
            Path(os.readlink(entry)).is_absolute()
            or not entry.resolve(strict=True).is_relative_to(tree)
        ):
            raise ValueError(f"reviewed source contains an external symlink: {entry}")
    for p in inputs["project_snapshot"].rglob("*"):
        if (
            p.name
            in {".git", ".env", ".pi", ".opencode", "opencode.json", "opencode.jsonc"}
            or p.suffix == ".lbdb"
        ):
            raise ValueError(
                f"remove local config, Git metadata and databases from reviewed snapshot: {p.name}"
            )
    if root:
        for item in WEFT:
            path = root / item
            if (
                not path.exists()
                or path.resolve() != path
                or any(overlap(path, p) for p in (*inputs.values(), output))
            ):
                raise ValueError(
                    f"missing, redirected or overlapping build input: {path}"
                )
            if path.is_dir():
                safe_tree(path, mounts, hidden)


def called(argv: list[str]) -> None:
    subprocess.run(argv, check=True, stdin=subprocess.DEVNULL, timeout=120)


def execute(
    *,
    harness: str,
    inputs: dict[str, Path],
    project: Path,
    project_key: str | None,
    weft_root: Path | None,
    output: Path,
    check: bool,
    question: str | None,
    model: str,
    semantic_search: bool = False,
) -> int:
    treatment = weft_root is not None
    semantic_search = treatment and semantic_search
    needs_embedding_key = not check and harness == "pi" and semantic_search
    if needs_embedding_key and "embedding_key" not in inputs:
        raise ValueError("semantic Pi requires an embedding key file")
    inputs = {
        k: v.resolve(strict=True)
        for k, v in inputs.items()
        if not (check and k == "auth_file")
        and (k != "embedding_key" or needs_embedding_key)
    }
    if not check and question is None and not sys.stdin.isatty():
        raise ValueError(
            "open needs an interactive terminal; use run --question for a batch turn"
        )
    if (
        harness not in {"pi", "opencode"}
        or harness == "pi"
        and model != "openai-codex/gpt-6.2-sol"
    ):
        raise ValueError("unsupported harness or Pi model")
    validate(inputs, project, output, weft_root)
    base = sandbox_base()
    output.mkdir(mode=0o700)
    manifest = {
        "harness": harness,
        "model": model,
        "project": str(project),
        "setup": str(weft_root) if weft_root else None,
        "semantic_search": semantic_search,
        "source_sha256": digest(inputs["project_snapshot"]),
        "transcript_access": "none",
        "database_sha256": digest(inputs["database"]) if treatment else None,
        "question": question,
        "mode": "check" if check else ("run" if question else "open"),
    }
    if weft_root:
        manifest["weft_sha256"] = {
            name: digest(weft_root / name)
            for name in (*WEFT, "pnpm-lock.yaml")
            if name != "node_modules" and (weft_root / name).exists()
        }
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    with tempfile.TemporaryDirectory(prefix="weft-trial-", dir="/tmp") as temp:
        scratch = Path(temp)
        git = fixture.stage(
            scratch,
            inputs.get("database") if treatment else None,
            project_key,
            project,
            node=inputs["node_runtime"] / "bin/node",
        )
        # bwrap cannot add .git to a read-only source bind. Assemble a private copy
        # first, then bind the entire project read-only, identically in both arms.
        repo = git.parent / "checkout"
        shutil.copytree(inputs["project_snapshot"], repo, symlinks=True)
        repo.chmod(
            0o700
        )  # Frozen source may itself be read-only; bind the copy RO below.
        git.rename(repo / ".git")
        if treatment:
            memory = repo / ".git/weft"
            memory.mkdir()
            (git.parent / fixture.STAGED_DATABASE).rename(memory / "memory.lbdb")

        def ro(source: Path, dest: str | Path) -> None:
            base.extend(("--ro-bind", str(source), str(dest)))

        ro(repo, project)
        ro(inputs["node_runtime"], "/opt/node")
        if weft_root:
            for item in WEFT:
                ro(weft_root / item, "/opt/weft/" + item)
        base.extend(
            (
                "--chdir",
                str(project),
                "--setenv",
                "PATH",
                "/opt/node/bin:/usr/bin:/bin",
                "--setenv",
                "LANG",
                "C.UTF-8",
                "--setenv",
                "TERM",
                "xterm-256color",
                "--setenv",
                "WEFT_LIVE_CAPTURE",
                "0",
            )
        )
        if harness == "pi":
            ro(inputs["pi_release"], "/opt/pi")
            ro(HERE / "registry.ts", "/opt/registry.ts")
        else:
            ro(inputs["opencode_binary"], "/opt/opencode")

        def arm(folder: Path, offline: bool) -> tuple[list[str], list[str], list[str]]:
            folder.mkdir(mode=0o700)
            cmd = [*base, "--bind", str(folder), "/output"]
            if harness == "pi":
                (folder / "sessions").mkdir()
                return configure_pi(cmd, treatment, semantic_search=semantic_search)
            argv = opencode.configure(
                cmd, treatment, folder, offline, model, semantic_search=semantic_search
            )
            return cmd, argv, []

        probe, argv, tools = arm(output / "check", True)
        binary = (
            "/opt/opencode" if harness == "opencode" else "/opt/pi/node_modules/.bin/pi"
        )
        version = subprocess.check_output(
            probe + [binary, "--version"], text=True, timeout=30
        ).strip()
        (output / "version.txt").write_text(version + "\n")
        if harness == "opencode" and version != "1.18.27":
            raise ValueError(
                f"OpenCode 1.18.27 required for the verified tool probe, found {version}"
            )
        called(
            probe
            + [
                "/bin/sh",
                "-ec",
                """test "$(git rev-parse --path-format=absolute --git-common-dir)" = "$PWD/.git"
            test ! -w .; test ! -e /relay; test ! -e /run-auth/key; test ! -e /sys; test ! -e /run
            test ! -e "$2"; test ! -e reviewed-history; test ! -L reviewed-history
            if [ -n "$3" ]; then test ! -e "$3"; fi
            test ! -e "$4"; test -z "${OPENAI_API_KEY+x}"
            test "$(grep -c : /proc/net/dev)" -eq 1
            if [ "$1" = none ]; then test ! -e .git/weft && test ! -e /opt/weft; else test -r .git/weft/memory.lbdb && test ! -w .git/weft/memory.lbdb; fi""",
                "probe",
                "weft" if treatment else "none",
                str(HISTORY),
                str(inputs.get("history", "")),
                str(AGENT / "auth.json"),
            ]
        )
        if treatment:
            # Use the mounted build's query code and the actual sandbox cwd.
            called(
                probe
                + [
                    "node",
                    "--input-type=module",
                    "-e",
                    """import {queryWeft,evidenceWeft} from '/opt/weft/extensions/weft-query.mjs';
              import {schemaVersion} from '/opt/weft/dist/schema.js';
              const {rows:[meta]}=await queryWeft('MATCH (m:WeftSchema) RETURN m.version AS version',process.cwd());
              if (meta?.version !== schemaVersion) throw Error('Selected Weft build and fixture schema differ');
              const {rows:[r]}=await queryWeft('MATCH (:Session)-[:HAS_TAKEAWAY]->(t:Takeaway)-[:CITES]->(:Entry) RETURN t.id AS id LIMIT 1',process.cwd());
              if (!(await evidenceWeft([r.id],process.cwd())).rows.length) throw Error('No scoped citation');""",
                ]
            )
        if treatment:
            # Older builds can omit semantic support only for explicit graph-only.
            # Never invoke a semantic query or synthesize a credential in check.
            called(
                probe
                + [
                    "node",
                    "--input-type=module",
                    "-e",
                    """import {existsSync} from 'node:fs';
                    const path = '/opt/weft/lib/memory-query.mjs';
                    const status = existsSync(path) ? (await import(path)).semanticSearchStatus : undefined;
                    if (process.argv[1] === 'semantic') {
                      if (!status?.().includes('Semantic search is unavailable without OPENAI_API_KEY.'))
                        throw Error('Selected Weft build did not advertise semantic search without a key; choose a compatible build or set semantic_search:false');
                    } else if (status && !status().includes('Semantic search is disabled')) {
                      throw Error('Selected Weft build did not advertise graph-only retrieval');
                    }""",
                    "semantic" if semantic_search else "graph-only",
                ]
            )
        called(probe + argv + (["--print"] if harness == "pi" else []))
        if harness == "pi" and not registry_matches(output / "check", tools):
            raise ValueError("Pi registered unexpected tools")
        if check:
            print(f"{harness} offline check passed ({version})")
            return 0
        folder = output / "live"
        cmd, argv, tools = arm(folder, False)
        if harness == "pi":
            args = LauncherArgs()
            args.question = question
            return launch(
                args,
                cmd,
                argv,
                inputs["auth_file"],
                folder,
                tools,
                embedding_key=inputs.get("embedding_key"),
            )
        # Only the dedicated credential and fixed OpenAI API route enter live OC.
        auth = inputs["auth_file"]
        if not auth.is_file() or auth.stat().st_mode & 0o077:
            raise ValueError("OpenCode needs a private (0600) API key file")
        hosts = scratch / "hosts"
        hosts.write_text(
            "127.0.0.1 localhost\n"
            + "".join(f"{ip} {host}\n" for host, ip in API_ENDPOINTS.items())
        )
        sockets = scratch / "relay"
        sockets.mkdir()
        cmd.extend(
            (
                "--ro-bind",
                str(auth),
                "/run-auth/key",
                "--ro-bind",
                str(sockets),
                "/relay",
                "--ro-bind",
                str(HERE / "bridge.py"),
                "/opt/bridge.py",
                "--ro-bind",
                str(hosts),
                "/etc/hosts",
                "--cap-add",
                "CAP_NET_BIND_SERVICE",
                "/usr/bin/python3",
                "-I",
                "/opt/bridge.py",
                "--openai-api",
            )
        )
        with listeners(sockets, endpoints=API_ENDPOINTS, verified=lambda: True):
            return subprocess.call(
                cmd + argv + (["run", question] if question is not None else [])
            )
