"""Configuration contract checks; the real runtime probe runs in --check."""

import json
import tempfile
import unittest
from pathlib import Path

from .opencode import PLUGIN, SKILLS, configure


class OpenCodeConfigTest(unittest.TestCase):
    def test_live_is_openai_only_and_accepts_caller_appended_args(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cmd: list[str] = []
            out = Path(tmp)
            argv = configure(cmd, True, out, False, "openai/gpt-4.1")
            config = json.loads(cmd[cmd.index("OPENCODE_CONFIG_CONTENT") + 1])
            self.assertEqual(config["enabled_providers"], ["openai"])
            self.assertEqual(config["model"], "openai/gpt-4.1")
            self.assertEqual(config["small_model"], config["model"])
            self.assertEqual(
                config["provider"]["openai"]["options"]["baseURL"],
                "https://api.openai.com/v1",
            )
            self.assertEqual(config["plugin"], [PLUGIN])
            self.assertIn("/bin/cat /run-auth/key", argv[3])
            self.assertIn('exec "$@"', argv[3])
            self.assertEqual(argv[-1], "/opt/opencode")
            self.assertTrue((out / "opencode/home").is_dir())
            self.assertNotIn("OPENAI_API_KEY", cmd)

    def test_offline_control_has_no_plugin_or_credentials(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cmd: list[str] = []
            argv = configure(cmd, False, Path(tmp), True, "")
            config = json.loads(cmd[cmd.index("OPENCODE_CONFIG_CONTENT") + 1])
            self.assertEqual(config["enabled_providers"], ["weft-probe"])
            self.assertEqual(config["plugin"], [])
            self.assertNotIn("weft_query", config["permission"])
            self.assertNotIn("skill", config["permission"])
            self.assertEqual(config["skills"]["paths"], [])
            self.assertEqual(
                argv,
                ["/opt/node/bin/node", "/opt/opencode-probe.mjs", "control"],
            )
            self.assertNotIn("/run-auth/key", cmd + argv)
            self.assertEqual(cmd[cmd.index("OPENCODE_DISABLE_PROJECT_CONFIG") + 1], "1")

    def test_treatment_check_uses_live_skills_and_permissions(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            configs = []
            for check in (False, True):
                cmd: list[str] = []
                configure(cmd, True, Path(tmp) / str(check), check, "gpt-4.1")
                configs.append(
                    json.loads(cmd[cmd.index("OPENCODE_CONFIG_CONTENT") + 1])
                )
            live, offline = configs
            self.assertEqual(live["skills"], offline["skills"])
            self.assertEqual(live["skills"]["paths"], [SKILLS])
            permissions = live["permission"]
            self.assertEqual(permissions, offline["permission"])
            self.assertEqual(
                permissions["skill"], {"*": "deny", "weft-memory": "allow"}
            )
            self.assertEqual(permissions["external_directory"]["*"], "deny")
            self.assertEqual(permissions["read"]["/run-auth/*"], "deny")

    def test_rejects_other_live_providers_before_mutation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cmd: list[str] = []
            with self.assertRaisesRegex(ValueError, "OpenAI model ID"):
                configure(cmd, False, Path(tmp), False, "anthropic/claude")
            self.assertEqual(cmd, [])
