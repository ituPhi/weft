"""Opt-in offline matrix: python3 -m benchmarks.isolated.check_matrix.

Build Weft first. Set WEFT_MATRIX_NODE_RUNTIME, WEFT_MATRIX_PI_RELEASE and
WEFT_MATRIX_OPENCODE_BINARY to explicit installed runtime paths. No auth or
network service is required. The candidate is an independent, instrumented copy
of the local build; this tests build selection, not version compatibility.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import cast

ROOT = Path(__file__).resolve().parents[2]
BUILD = ("dist", "extensions", "lib", "node_modules", "package.json")
RUNTIMES = {
    "node_runtime": "WEFT_MATRIX_NODE_RUNTIME",
    "pi_release": "WEFT_MATRIX_PI_RELEASE",
    "opencode_binary": "WEFT_MATRIX_OPENCODE_BINARY",
}


def read_json(path: Path) -> dict[str, object]:
    return cast(dict[str, object], json.loads(path.read_text(encoding="utf-8")))


def fixture_catalog(
    directory: Path, runtimes: dict[str, str]
) -> tuple[Path, list[Path]]:
    source, history, candidate = (
        directory / name for name in ("src", "history", "candidate")
    )
    source.mkdir()
    history.mkdir()
    candidate.mkdir()
    readme = source / "README.md"
    readme.write_text("# Synthetic source fixture\n", encoding="utf-8")
    reviewed = history / "reviewed.txt"
    reviewed.write_text(
        "Synthetic reviewed history. No real sessions.\n", encoding="utf-8"
    )
    database = directory / "memory.lbdb"
    node = Path(runtimes["node_runtime"]) / "bin/node"
    seeded = subprocess.run(
        [
            str(node),
            "--input-type=module",
            "-e",
            """
import { key, seed } from './benchmarks/isolated/synthetic-fixture.mjs';
await seed(process.argv[1]);
console.log(key);
""",
            str(database),
        ],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
        timeout=30,
    )
    for name in BUILD:
        original = ROOT / name
        if original.is_dir():
            _ = shutil.copytree(original, candidate / name, symlinks=True)
        else:
            _ = shutil.copy2(original, candidate / name)
    config = directory / "bench.json"
    secret = directory / "offline-auth-sentinel"
    secret.write_text("synthetic, not a credential\n", encoding="utf-8")
    # This module is called by the launcher inside each candidate treatment.
    # Probe actual host paths and an inherited environment canary without
    # reading any host data, then leave a receipt in the isolated output bind.
    hidden = [ROOT, directory, database, config, secret, *map(Path, runtimes.values())]
    with (candidate / "extensions/weft-query.mjs").open("a", encoding="utf-8") as probe:
        _ = probe.write(f"""
import {{ existsSync as canaryExists, writeFileSync as canaryWrite }} from 'node:fs';
const hidden = {json.dumps(list(map(str, hidden)))};
if (hidden.some((path) => canaryExists(path)) || process.env.WEFT_MATRIX_CANARY)
  throw new Error('A host path or inherited environment canary is visible');
canaryWrite('/output/matrix-isolation.txt', 'host paths and env absent\\n');
""")
    config.write_text(
        json.dumps(
            {
                "fixtures": {
                    "synthetic": {
                        "project_snapshot": str(source),
                        "history": str(history),
                        "project": "/workspace/matrix",
                        "project_key": seeded.stdout.strip(),
                        "database": str(database),
                    }
                },
                "setups": {
                    "current": {"weft_root": str(ROOT)},
                    "candidate": {
                        "weft_root": str(candidate),
                        "semantic_search": False,
                    },
                },
                "runtimes": runtimes,
                "auth": {"pi": str(secret), "opencode": str(secret)},
            }
        ),
        encoding="utf-8",
    )
    return config, [readme, reviewed, database, config, secret]


def verify(
    output: Path, harness: str, setup: str, directory: Path
) -> dict[str, object]:
    manifest = read_json(output / "manifest.json")
    root = {
        "none": None,
        "current": str(ROOT),
        "candidate": str(directory / "candidate"),
    }[setup]
    assert manifest["harness"] == harness and manifest["setup"] == root, manifest
    assert manifest["mode"] == "check" and manifest["question"] is None, manifest
    assert manifest["project"] == "/workspace/matrix", manifest
    assert manifest["semantic_search"] is (setup == "current"), manifest
    assert not (output / "live").exists()
    assert (output / "version.txt").read_text(encoding="utf-8").strip()
    treatment = setup != "none"
    assert (manifest["database_sha256"] is not None) == treatment, manifest
    assert ("weft_sha256" in manifest) == treatment, manifest
    check = output / "check"
    if harness == "pi":
        tools = cast(
            list[str], json.loads((check / "tools.json").read_text(encoding="utf-8"))
        )
    else:
        report = read_json(check / "opencode-probe.json")
        assert report["arm"] == ("treatment" if treatment else "control"), report
        assert report["sourceReadable"] is True, report
        assert report["semanticSearch"] is (setup == "current"), report
        assert report["skillLoaded"] == report["querySucceeded"] == treatment, report
        tools = cast(list[str], report["tools"])
    assert ("weft_query" in tools) == treatment, tools
    if setup == "candidate":
        assert (check / "matrix-isolation.txt").read_text(
            encoding="utf-8"
        ) == "host paths and env absent\n"
    return manifest


def main() -> None:
    runtimes = {
        key: str(Path(os.environ[env]).expanduser().resolve(strict=True))
        for key, env in RUNTIMES.items()
    }
    with tempfile.TemporaryDirectory(prefix="weft-check-matrix-") as temp:
        directory = Path(temp).resolve()
        config, originals = fixture_catalog(directory, runtimes)
        before = {path: path.read_bytes() for path in originals}
        manifests: dict[tuple[str, str], dict[str, object]] = {}
        errors: list[str] = []
        for harness in ("pi", "opencode"):
            for setup in ("none", "current", "candidate"):
                result = subprocess.run(
                    [
                        str(Path(runtimes["node_runtime"]) / "bin/node"),
                        "scripts/weft.mjs",
                        "bench",
                        "check",
                        "synthetic",
                        "--harness",
                        harness,
                        "--setup",
                        setup,
                        "--config",
                        str(config),
                    ],
                    cwd=ROOT,
                    stdin=subprocess.DEVNULL,
                    capture_output=True,
                    text=True,
                    env={
                        **os.environ,
                        "PATH": f"{runtimes['node_runtime']}/bin:{os.defpath}",
                        "WEFT_MATRIX_CANARY": "host-only",
                    },
                    check=False,
                    timeout=210,
                )
                print(
                    f"{harness}/{setup}: exit {result.returncode}\n{result.stdout}{result.stderr}",
                    flush=True,
                )
                outputs = [
                    line.removeprefix("Benchmark output: ")
                    for line in result.stderr.splitlines()
                    if line.startswith("Benchmark output: ")
                ]
                if result.returncode or len(outputs) != 1:
                    errors.append(f"{harness}/{setup}")
                    continue
                manifests[harness, setup] = verify(
                    Path(outputs[0]), harness, setup, directory
                )
        assert {path: path.read_bytes() for path in originals} == before, (
            "Original fixture bytes changed"
        )
        assert sorted(path.name for path in (directory / "src").iterdir()) == [
            "README.md"
        ]
        assert sorted(path.name for path in (directory / "history").iterdir()) == [
            "reviewed.txt"
        ]
        assert not (directory / "memory.lbdb.wal").exists()
        if errors:
            raise SystemExit(f"Matrix failed: {', '.join(errors)}")
        assert all(m["transcript_access"] == "none" for m in manifests.values())
        for field in ("source_sha256",):
            assert len({str(manifest[field]) for manifest in manifests.values()}) == 1
        assert (
            len(
                {
                    str(manifest["database_sha256"])
                    for (harness, setup), manifest in manifests.items()
                    if setup != "none"
                }
            )
            == 1
        )
        for harness in ("pi", "opencode"):
            assert (
                manifests[harness, "current"]["weft_sha256"]
                != manifests[harness, "candidate"]["weft_sha256"]
            )
        print("All six offline trials passed; original fixtures unchanged.")


if __name__ == "__main__":
    main()
