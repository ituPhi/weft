"""Configure the pinned OpenCode benchmark runtime inside the shared sandbox."""

from __future__ import annotations

import json
import re
from pathlib import Path

API_HOST = "api.openai.com"
OPENCODE = "/opt/opencode"
PLUGIN = "file:///opt/weft/extensions/opencode/weft-plugin.mjs"
SKILLS = "/opt/weft/extensions/skills/weft-memory"
PROBE = Path(__file__).with_name("opencode-probe.mjs")


def configure(
    cmd: list[str],
    treatment: bool,
    output: Path,
    check: bool,
    model: str,
    *,
    semantic_search: bool = False,
) -> list[str]:
    """Append bwrap options; return argv (append `run`, question for a batch turn).

    The caller owns mount validation, --clearenv, network isolation, and binding
    the fresh private output directory to /output. Check mode needs loopback only;
    live mode needs the fixed API relay and a read-only /run-auth/key mount.
    """
    model_id = "probe" if check else model.removeprefix("openai/")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.:-]*", model_id):
        raise ValueError(
            "OpenCode model must be an OpenAI model ID (optionally openai/ prefixed)"
        )
    provider = "weft-probe" if check else "openai"
    config = {
        "plugin": [PLUGIN] if treatment else [],
        "enabled_providers": [provider],
        "provider": {
            provider: {
                "npm": "@ai-sdk/openai-compatible" if check else "@ai-sdk/openai",
                "options": {
                    "baseURL": "http://127.0.0.1:1/v1"
                    if check
                    else f"https://{API_HOST}/v1",
                },
                "models": {
                    model_id: {"name": model_id, "tool_call": True, "reasoning": False}
                },
            }
        },
        "model": f"{provider}/{model_id}",
        "small_model": f"{provider}/{model_id}",
        "autoupdate": False,
        "share": "disabled",
        "mcp": {},
        "lsp": False,
        "skills": {"paths": [SKILLS] if treatment else [], "urls": []},
        "permission": {
            "*": "deny",
            "read": {"*": "allow", "/run-auth": "deny", "/run-auth/*": "deny"},
            "glob": "allow",
            "grep": "allow",
            "list": "allow",
            "external_directory": {"*": "deny"},
            **(
                {"weft_query": "allow", "skill": {"*": "deny", "weft-memory": "allow"}}
                if treatment
                else {}
            ),
        },
    }
    state = "/output/opencode"
    # Do not use system, host or checkout settings, including the user's TUI config.
    env = {
        "HOME": f"{state}/home",
        "XDG_CONFIG_HOME": f"{state}/config",
        "XDG_DATA_HOME": f"{state}/data",
        "XDG_STATE_HOME": f"{state}/state",
        "XDG_CACHE_HOME": f"{state}/cache",
        "OPENCODE_CONFIG_DIR": f"{state}/config/opencode",
        "OPENCODE_CONFIG_CONTENT": json.dumps(config),
        "OPENCODE_DISABLE_AUTOUPDATE": "1",
        "OPENCODE_DISABLE_DEFAULT_PLUGINS": "1",
        "OPENCODE_DISABLE_PROJECT_CONFIG": "1",
        "OPENCODE_DISABLE_CLAUDE_CODE": "1",
        "OPENCODE_DISABLE_EXTERNAL_SKILLS": "1",
        "OPENCODE_DISABLE_FFF": "1",
        "OPENCODE_DISABLE_LSP_DOWNLOAD": "1",
        "OPENCODE_DISABLE_MODELS_FETCH": "1",
        "OPENCODE_DISABLE_SHARE": "1",
        "NPM_CONFIG_REGISTRY": "http://127.0.0.1:1",
        "WEFT_CAPTURE": "0",
        "WEFT_LIVE_CAPTURE": "0",
        "WEFT_SEMANTIC_SEARCH": "1" if treatment and semantic_search else "0",
    }
    # A fresh output keeps OpenCode's own auth/session data distinct in each arm.
    (output / "opencode" / "home").mkdir(parents=True)
    for key, value in env.items():
        cmd.extend(("--setenv", key, value))
    for key in ("WEFT_DB_PATH", "WEFT_PROJECT"):
        cmd.extend(("--unsetenv", key))
    if check:
        cmd.extend(("--ro-bind", str(PROBE), "/opt/opencode-probe.mjs"))
        return [
            "/opt/node/bin/node",
            "/opt/opencode-probe.mjs",
            "treatment" if treatment else "control",
        ]
    return [
        "/bin/sh",
        "-eu",
        "-c",
        'OPENAI_API_KEY=$(/bin/cat /run-auth/key); test -n "$OPENAI_API_KEY"; '
        'export OPENAI_API_KEY; exec "$@"',
        "opencode-auth",
        OPENCODE,
    ]
