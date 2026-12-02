"""Stage per-invocation metadata; the caller mounts the source snapshot separately."""

from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

STAGED_DATABASE = "experiment.lbdb"


def _require_no_wal(database: Path) -> None:
    wal = database.with_name(database.name + ".wal")
    if wal.exists() or wal.is_symlink():
        raise ValueError("Fixture database has a WAL; close and checkpoint it first")


def stage(
    directory: Path,
    database: Path | None,
    project_key: str | None,
    sandbox_project: Path,
    *,
    node: Path | str = "node",
) -> Path:
    """Return fresh synthetic .git under directory, with a treatment DB beside it.

    The input DB must be a closed, checkpointed regular file. Mount the returned
    directory at sandbox_project/.git and its treatment sibling separately.
    """
    if not sandbox_project.is_absolute() or ".." in sandbox_project.parts:
        raise ValueError("Expected an absolute sandbox project path without '..'")
    if database is not None and not project_key:
        raise ValueError("Treatment fixture requires an explicit source project key")
    private = Path(tempfile.mkdtemp(prefix="fixture-", dir=directory))
    try:
        git = private / ".git"
        # An unborn repository is enough for rev-parse --absolute-git-dir.
        # Write it directly so no host Git configuration or templates are read.
        (git / "objects").mkdir(parents=True)
        (git / "refs").mkdir()
        (git / "HEAD").write_text("ref: refs/heads/main\n", encoding="ascii")
        if database is not None:
            if not database.is_file() or database.is_symlink():
                raise ValueError("Expected a closed, regular fixture database file")
            _require_no_wal(database)
            before = database.stat()
            copy = private / STAGED_DATABASE
            shutil.copyfile(database, copy)
            _require_no_wal(database)
            after = database.stat()
            if (
                before.st_ino != after.st_ino
                or before.st_size != after.st_size
                or before.st_mtime_ns != after.st_mtime_ns
                or before.st_ctime_ns != after.st_ctime_ns
            ):
                raise ValueError("Fixture database changed during staging")
            copy.chmod(0o600)
            result = subprocess.run(
                [
                    str(node),
                    str(Path(__file__).with_name("fixture.mjs")),
                    str(copy),
                    project_key or "",
                    str(sandbox_project / ".git"),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            if result.returncode:
                raise ValueError(
                    f"Cannot stage fixture database: {result.stderr.strip()}"
                )
            _require_no_wal(copy)
        return git
    except BaseException:
        shutil.rmtree(private)
        raise
