"""Reject contaminated shared fixtures before either harness starts."""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from benchmarks.isolated.bridge import ENDPOINTS
from benchmarks.isolated.run import LauncherArgs, configure_pi, launch
from benchmarks.isolated.trial import validate


class TrialValidationTests(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.inputs = {
            k: self.root / k for k in ("project_snapshot", "history", "database")
        }
        self.inputs["project_snapshot"].mkdir()
        self.inputs["history"].mkdir()
        self.inputs["database"].write_bytes(b"not a real database")

    def verify(self, project: str = "/workspace/demo") -> None:
        validate(self.inputs, Path(project), self.root / "output", None)

    def test_rejects_external_symlinks_in_both_shared_inputs(self) -> None:
        for key in ("project_snapshot",):
            alias = self.inputs[key] / "reviewed.txt"
            alias.symlink_to("../database")
            with self.assertRaisesRegex(ValueError, "external symlink"):
                self.verify()
            alias.unlink()
        self.verify()

    def test_rejects_embedding_key_hardlinked_into_source(self) -> None:
        key = self.root / "embedding"
        key.touch(mode=0o600)
        self.inputs["embedding_key"] = key
        os.link(key, self.inputs["project_snapshot"] / "notes.txt")
        with self.assertRaisesRegex(ValueError, "hard-linked"):
            self.verify()

    def test_control_rejects_transcript_alias_in_source(self) -> None:
        transcript = self.inputs["history"] / "reviewed.txt"
        transcript.write_text("private")
        os.link(transcript, self.inputs["project_snapshot"] / "notes.txt")
        with self.assertRaisesRegex(ValueError, "hard-linked"):
            self.verify()

    def test_rejects_repo_config_or_reserved_sandbox_destinations(self) -> None:
        with self.assertRaisesRegex(ValueError, "sandbox path"):
            self.verify("/run-auth")
        for name in (".git", ".opencode", "opencode.json", "reviewed-history"):
            entry = self.inputs["project_snapshot"] / name
            entry.touch()
            with self.assertRaises(ValueError):
                self.verify()
            entry.unlink()


class PiLaunchTests(unittest.TestCase):
    def test_only_semantic_treatment_adds_the_api_route_and_key_mount(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            auth = directory / "oauth.json"
            auth.write_text('{"openai-codex":{"type":"oauth"}}')
            key = directory / "key"
            key.touch(mode=0o600)
            args = LauncherArgs()
            args.question = "Synthetic question"
            for treatment, semantic in ((False, False), (True, False), (True, True)):
                cmd, pi, tools = configure_pi([], treatment, semantic_search=semantic)
                self.assertEqual(
                    cmd[cmd.index("WEFT_SEMANTIC_SEARCH") + 1], str(int(semantic))
                )
                with (
                    patch("benchmarks.isolated.run.listeners") as listeners,
                    patch("benchmarks.isolated.run.subprocess.run") as run,
                ):
                    run.return_value.returncode = 0
                    launch(
                        args,
                        cmd,
                        pi,
                        auth,
                        directory,
                        tools,
                        embedding_key=key if semantic else None,
                    )
                endpoints = listeners.call_args.kwargs["endpoints"]
                self.assertEqual(
                    set(endpoints) - set(ENDPOINTS),
                    {"api.openai.com"} if semantic else set(),
                )
                self.assertEqual(len(endpoints.values()), len(set(endpoints.values())))
                argv = run.call_args.args[0]
                self.assertEqual("--codex-with-embeddings" in argv, semantic)
                self.assertEqual("/run-auth/key" in argv, semantic)
                self.assertEqual(
                    any("export OPENAI_API_KEY" in arg for arg in argv), semantic
                )
