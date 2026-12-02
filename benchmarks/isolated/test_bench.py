"""Offline CLI tests: synthetic inputs, no sandbox or credential access."""

from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from types import ModuleType
from unittest.mock import Mock, patch

from benchmarks.isolated import bench


class BenchCliTests(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        local = self.root / ".local"
        local.mkdir()
        self.outputs = local / "bench/outputs"
        self.config = local / "bench/bench.json"
        self.config.parent.mkdir()
        self.inputs = {
            name: local / name
            for name in (
                "source",
                "history",
                "node",
                "pi",
                "oc",
                "db",
                "alternate",
                "auth",
                "embedding",
            )
        }
        for name, path in self.inputs.items():
            if name in ("source", "history", "node", "pi"):
                path.mkdir()
            else:
                path.touch()
        self.fixture = {
            "project_snapshot": str(self.inputs["source"]),
            "history": str(self.inputs["history"]),
            "project": "/workspace/demo",
            "project_key": "original",
            "database": str(self.inputs["db"]),
        }
        self.auth = {
            "pi": str(self.inputs["auth"]),
            "opencode": "/missing/not-needed-for-check",
        }
        self.catalog = {
            "fixtures": {"demo": self.fixture},
            "setups": {
                "current": {"weft_root": str(self.root)},
                "candidate": {
                    "weft_root": str(self.root),
                    "database": str(self.inputs["alternate"]),
                    "project_key": "candidate-key",
                },
            },
            "runtimes": {
                "node_runtime": str(self.inputs["node"]),
                "pi_release": str(self.inputs["pi"]),
                "opencode_binary": str(self.inputs["oc"]),
            },
            "auth": self.auth,
        }
        backend = ModuleType("benchmarks.isolated.trial")
        self.execute = Mock(side_effect=self.execute_trial)
        setattr(backend, "execute", self.execute)
        root_patch = patch.object(bench, "ROOT", self.root)
        module_patch = patch.dict(sys.modules, {backend.__name__: backend})
        for patcher in (root_patch, module_patch):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.stderr = io.StringIO()

    def execute_trial(self, *, output: Path, **_: object) -> int:
        self.assertTrue(output.parent.is_dir())
        self.assertFalse(output.exists())
        self.assertEqual(output.parent.stat().st_mode & 0o777, 0o700)
        output.mkdir()
        return 7

    def invoke(self, command: str, harness: str, setup: str, *extra: str) -> int:
        self.config.write_text(json.dumps(self.catalog), encoding="utf-8")
        with redirect_stderr(self.stderr):
            return bench.main(
                [command, "demo", "--harness", harness, "--setup", setup, *extra]
            )

    def test_check_is_credential_free_and_keeps_control_leak_check_database(
        self,
    ) -> None:
        self.assertEqual(self.invoke("check", "opencode", "none"), 7)
        call = self.execute.call_args.kwargs
        self.assertTrue(call["check"])
        self.assertIsNone(call["question"])
        self.assertIsNone(call["weft_root"])
        self.assertFalse(call["semantic_search"])
        self.assertEqual(call["project"], Path("/workspace/demo"))
        self.assertEqual(call["model"], "openai/gpt-4.1")
        self.assertEqual(
            call["inputs"],
            {
                "project_snapshot": self.inputs["source"],
                "history": self.inputs["history"],
                "node_runtime": self.inputs["node"],
                "opencode_binary": self.inputs["oc"],
                "database": self.inputs["db"],
            },
        )

    def test_live_commands_use_fresh_outputs_and_selected_setup(self) -> None:
        self.auth["opencode"] = str(self.inputs["embedding"])
        self.catalog["setups"]["candidate"]["semantic_search"] = False
        self.assertEqual(self.invoke("open", "pi", "current"), 7)
        opened = self.execute.call_args.kwargs
        self.assertFalse(opened["check"])
        self.assertIsNone(opened["question"])
        self.assertEqual(opened["inputs"]["database"], self.inputs["db"])
        self.assertEqual(opened["project_key"], "original")
        self.assertTrue(opened["semantic_search"])
        self.assertEqual(opened["inputs"]["embedding_key"], self.inputs["embedding"])
        self.assertEqual(
            self.invoke("run", "pi", "candidate", "--question", "What changed?"), 7
        )
        run = self.execute.call_args.kwargs
        self.assertFalse(run["check"])
        self.assertFalse(run["semantic_search"])
        self.assertNotIn("embedding_key", run["inputs"])
        self.assertEqual(run["question"], "What changed?")
        self.assertEqual(run["project_key"], "candidate-key")
        self.assertEqual(run["weft_root"], self.root)
        self.assertEqual(run["model"], "openai-codex/gpt-6.2-sol")
        self.assertEqual(run["inputs"]["auth_file"], self.inputs["auth"])
        self.assertEqual(run["inputs"]["pi_release"], self.inputs["pi"])
        self.assertEqual(run["inputs"]["database"], self.inputs["alternate"])
        self.assertNotEqual(opened["output"], run["output"])
        self.assertTrue(opened["output"].is_dir())
        self.assertTrue(run["output"].is_dir())

    def test_semantic_check_does_not_resolve_either_credential(self) -> None:
        self.auth["pi"] = "/missing/pi"
        for harness in ("pi", "opencode"):
            self.assertEqual(self.invoke("check", harness, "current"), 7)
            call = self.execute.call_args.kwargs
            self.assertTrue(call["semantic_search"])
            self.assertNotIn("auth_file", call["inputs"])
            self.assertNotIn("embedding_key", call["inputs"])

    def test_live_opencode_reuses_model_auth_in_both_modes(self) -> None:
        self.auth["opencode"] = str(self.inputs["embedding"])
        self.catalog["setups"]["candidate"]["semantic_search"] = False
        for setup in ("none", "current", "candidate"):
            self.assertEqual(self.invoke("open", "opencode", setup), 7)
            call = self.execute.call_args.kwargs
            self.assertIs(call["semantic_search"], setup == "current")
            self.assertEqual(call["inputs"]["auth_file"], self.inputs["embedding"])
            self.assertNotIn("embedding_key", call["inputs"])

    def test_semantic_pi_requires_extra_key_only_for_live_treatment(self) -> None:
        del self.auth["opencode"]
        self.assertEqual(self.invoke("open", "pi", "none"), 7)
        self.assertNotIn("embedding_key", self.execute.call_args.kwargs["inputs"])
        self.assertEqual(self.invoke("open", "pi", "current"), 2)
        self.assertIn("auth.opencode", self.stderr.getvalue())

    def test_rejects_non_boolean_semantic_setting(self) -> None:
        self.catalog["setups"]["current"]["semantic_search"] = "false"
        self.assertEqual(self.invoke("check", "pi", "current"), 2)
        self.assertIn("JSON boolean", self.stderr.getvalue())
        self.execute.assert_not_called()

    def test_rejects_checkout_path_after_resolving_symlinks(self) -> None:
        source = self.root / "checked-in-source"
        source.mkdir()
        link = self.config.parent / "link"
        link.symlink_to(source, target_is_directory=True)
        self.fixture["project_snapshot"] = str(link)
        self.assertEqual(self.invoke("check", "pi", "none"), 2)
        self.assertIn("outside checkouts", self.stderr.getvalue())
        self.execute.assert_not_called()
        self.assertFalse(self.outputs.exists())

    def test_rejects_symlinked_output_root(self) -> None:
        self.outputs.symlink_to(self.root, target_is_directory=True)
        self.assertEqual(self.invoke("check", "pi", "none"), 2)
        self.assertIn("must not traverse symlinks", self.stderr.getvalue())
        self.execute.assert_not_called()

    def test_requires_question_for_run_only_and_dedicated_auth_for_live(self) -> None:
        with self.assertRaises(SystemExit):
            self.invoke("run", "pi", "none")
        with self.assertRaises(SystemExit):
            self.invoke("check", "pi", "none", "--question", "What changed?")
        self.auth.clear()
        self.assertEqual(self.invoke("open", "pi", "none"), 2)
        self.assertIn("dedicated file", self.stderr.getvalue())
        self.execute.assert_not_called()

    def test_rejects_duplicate_catalog_entries(self) -> None:
        self.config.write_text('{"auth": {}, "auth": {}}', encoding="utf-8")
        with redirect_stderr(self.stderr):
            self.assertEqual(
                bench.main(["check", "demo", "--harness", "pi", "--setup", "none"]), 2
            )
        self.assertIn("duplicate catalog", self.stderr.getvalue())
        self.execute.assert_not_called()
