"""Launch a named, reviewed retrieval benchmark fixture on Linux."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Mapping, cast

ROOT = Path(__file__).resolve().parents[2]
MODELS = {"pi": "openai-codex/gpt-6.2-sol", "opencode": "openai/gpt-4.1"}
RUNTIMES = {"pi": "pi_release", "opencode": "opencode_binary"}


class Args(argparse.Namespace):
    command: str
    fixture: str
    harness: str
    setup: str
    config: Path
    question: str | None


def object_at(value: object, label: str) -> Mapping[str, object]:
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be a JSON object")
    return cast(Mapping[str, object], value)


def fields(
    value: object, label: str, required: set[str], optional: set[str] | None = None
) -> Mapping[str, object]:
    record = object_at(value, label)
    if not required <= record.keys() <= required | (optional or set()):
        raise ValueError(f"missing or unexpected fields in {label}")
    return record


def unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    record: dict[str, object] = {}
    for key, value in pairs:
        if key in record:
            raise ValueError("duplicate catalog field or name")
        record[key] = value
    return record


def absolute(value: object, label: str) -> Path:
    if not isinstance(value, str) or not Path(value).is_absolute() or "\0" in value:
        raise ValueError(f"{label} must be an absolute path")
    return Path(value)


def private_path(path: Path, label: str) -> None:
    local = ROOT / ".local"
    for directory in (path, *path.parents):
        git = directory / ".git"
        if not (git.exists() or git.is_symlink() or directory == ROOT):
            continue
        if directory != ROOT or not path.is_relative_to(local):
            raise ValueError(
                f"{label} must be outside checkouts or under Weft's .local/"
            )


def host_path(
    value: object, label: str, *, directory: bool = False, private: bool = True
) -> Path:
    path = absolute(value, label).resolve(strict=True)
    if private:
        private_path(path, label)
    if not (path.is_dir() if directory else path.is_file()):
        raise ValueError(f"{label} has the wrong file type")
    return path


def select(args: Args) -> tuple[dict[str, Path], Path, str | None, Path | None, bool]:
    config = args.config.resolve(strict=True)
    private_path(config, "config")
    if not config.is_file():
        raise ValueError("config must be a regular file")
    catalog = fields(
        json.loads(config.read_text(encoding="utf-8"), object_pairs_hook=unique_object),
        "catalog",
        {"fixtures", "setups", "runtimes", "auth"},
    )
    fixtures = object_at(catalog["fixtures"], "fixtures")
    setups = fields(catalog["setups"], "setups", set(), {"current", "candidate"})
    runtimes = fields(
        catalog["runtimes"], "runtimes", {"node_runtime"}, set(RUNTIMES.values())
    )
    auth = fields(catalog["auth"], "auth", set(), set(MODELS))
    if args.fixture not in fixtures:
        raise ValueError(f"unknown fixture: {args.fixture}")
    fixture = fields(
        fixtures[args.fixture],
        "fixture",
        {"project_snapshot", "project"},
        {"project_key", "database", "history"},
    )
    project = absolute(fixture["project"], "project")
    if (
        project.anchor != "/"
        or project == Path("/")
        or ".." in project.parts
        or str(project) != fixture["project"]
    ):
        raise ValueError("project must be a normalized, non-root sandbox path")

    runtime = RUNTIMES[args.harness]
    if runtime not in runtimes:
        raise ValueError(f"runtimes must define {runtime} for {args.harness}")
    inputs = {
        key: host_path(fixture[key], key, directory=True)
        for key in ("project_snapshot", "history")
        if key in fixture
    }
    inputs["node_runtime"] = host_path(
        runtimes["node_runtime"], "node_runtime", directory=True, private=False
    )
    inputs[runtime] = host_path(
        runtimes[runtime], runtime, directory=runtime == "pi_release", private=False
    )
    if args.command != "check":
        if args.harness not in auth:
            raise ValueError(f"auth must define a dedicated file for {args.harness}")
        inputs["auth_file"] = host_path(auth[args.harness], "auth_file")

    database = fixture.get("database")
    project_key = fixture.get("project_key")
    weft_root = None
    semantic_search = False
    if args.setup != "none":
        if args.setup not in setups:
            raise ValueError(f"catalog does not define setup: {args.setup}")
        setup = fields(
            setups[args.setup],
            "setup",
            {"weft_root"},
            {"project_key", "database", "semantic_search"},
        )
        semantic_search = setup.get("semantic_search", True)
        if not isinstance(semantic_search, bool):
            raise ValueError("setup semantic_search must be a JSON boolean")
        if semantic_search and args.harness == "pi" and args.command != "check":
            if "opencode" not in auth:
                raise ValueError(
                    "semantic Pi requires an API key file in auth.opencode"
                )
            inputs["embedding_key"] = host_path(auth["opencode"], "auth.opencode")
        weft_root = host_path(
            setup["weft_root"], "weft_root", directory=True, private=False
        )
        database = setup.get("database", database)
        project_key = setup.get("project_key", project_key)
        if database is None or project_key is None:
            raise ValueError("treatment requires a database and project_key")
    if project_key is not None and (
        not isinstance(project_key, str)
        or not project_key.strip()
        or "\0" in project_key
    ):
        raise ValueError("project_key must be a nonblank string")
    if database is not None:
        inputs["database"] = host_path(database, "database")

    paths = [config, *inputs.values()]
    for index, path in enumerate(paths):
        if any(
            path.is_relative_to(other) or other.is_relative_to(path)
            for other in paths[:index]
        ):
            raise ValueError("catalog, fixture and runtime inputs must not overlap")
    return inputs, project, project_key, weft_root, semantic_search


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("open", "check", "run"))
    parser.add_argument("fixture")
    parser.add_argument("--harness", choices=tuple(MODELS), required=True)
    parser.add_argument(
        "--setup", choices=("none", "current", "candidate"), required=True
    )
    parser.add_argument("--config", type=Path, default=ROOT / ".local/bench/bench.json")
    parser.add_argument("--question")
    args = parser.parse_args(argv, namespace=Args())
    if args.command == "run":
        if not args.question or not args.question.strip():
            parser.error("run requires a nonblank --question")
    elif args.question is not None:
        parser.error("--question is only valid with run")

    try:
        if sys.platform != "linux":
            raise ValueError("bench requires Linux")
        inputs, project, project_key, weft_root, semantic_search = select(args)
        from benchmarks.isolated.trial import execute

        outputs = ROOT / ".local/bench/outputs"
        if outputs.resolve() != outputs:
            raise ValueError("output directory must not traverse symlinks")
        private_path(outputs, "output directory")
        if any(
            outputs.is_relative_to(path) or path.is_relative_to(outputs)
            for path in (*inputs.values(), args.config.resolve())
        ):
            raise ValueError("output directory overlaps a benchmark input")
        outputs.mkdir(mode=0o700, parents=True, exist_ok=True)
        # Reserve a private parent, leaving the result leaf for the backend.
        output = Path(tempfile.mkdtemp(prefix="trial-", dir=outputs)) / "result"
        print(f"Benchmark output: {output}", file=sys.stderr)
        return execute(
            harness=args.harness,
            inputs=inputs,
            project=project,
            project_key=project_key,
            weft_root=weft_root,
            output=output,
            check=args.command == "check",
            question=args.question,
            model=MODELS[args.harness],
            semantic_search=semantic_search,
        )
    except subprocess.CalledProcessError as error:
        print(
            f"bench: sandbox command failed (exit {error.returncode})", file=sys.stderr
        )
        return 1
    except subprocess.TimeoutExpired:
        print("bench: sandbox check timed out", file=sys.stderr)
        return 1
    except (OSError, ValueError, RuntimeError) as error:
        print(f"bench: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
