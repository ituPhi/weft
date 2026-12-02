# Isolated Pi retrieval harness

For new Pi or OpenCode trials with a named fixture and `none`, `current`, or `candidate` setup, use the [multi-harness launcher](BENCH.md). These older Pi commands remain supported.

Use this launcher when comparing **no Weft** (`control`) against **read-only graph retrieval** (`treatment`). Both agents get the same frozen project and reviewed historical messages, but not each other’s sessions. This is a **transcript-enabled control**, as in benchmarks 01 and 02, not a source-only baseline. Do not use this launcher for a new plain-agent vs. Weft comparison. The treatment additionally gets Weft and a frozen database. This harness does not build memory, score answers, or run as part of normal imports. It isn't a generic sandbox for untrusted programs.

## Prepare once per fixture set

1. Use Linux with working unprivileged Bubblewrap (`bwrap`), Python 3.9+, a pinned Pi release and Node 24+. In the Weft checkout run `pnpm install --frozen-lockfile && pnpm run build`.
2. In a private directory (e.g. `.local/bench/`), stage read-only **copies** of the project, reviewed history, and closed database. Do not use an active checkout, the whole Pi profile, an answer key, a running database, or prior output as a fixture. Review hidden files too. Anything in a mounted source or history directory may reach the model. Use source snapshots without `.git`, `.env`, credentials, or unreviewed transcripts.
3. Copy [`config.example.json`](config.example.json) to the private directory. Replace example paths with absolute paths. `project_snapshot` is the frozen source on this machine; `project` is its location **inside** the sandbox and must match the project key in the DB. `pi_release` contains `node_modules/.bin/pi`; `node_runtime` contains `bin/node`. Optionally specify `frontend_snapshot` and `frontend_mount` together for a second source tree. Use `agent_context` only for reviewed instructions meant for both arms.
4. Use a dedicated, least-privilege Pi provider credential for a live run. Never put credentials or private paths in a checked-in config. Record the input revisions or hashes and versions in the private experiment notes. Changing the launcher, runtimes, model or inputs creates a new experiment; it cannot recreate an old result exactly.

## Check both arms without a model turn

From the Weft repo root:

```sh
cfg="$PWD/.local/bench/config.json"
mkdir -p "$PWD/.local/bench/outputs"
out=$(mktemp -d "$PWD/.local/bench/outputs/pair-XXXXXX")
python3 -m benchmarks.isolated.run control   --config "$cfg" --output "$out/check-control"   --check
python3 -m benchmarks.isolated.run treatment --config "$cfg" --output "$out/check-treatment" --check
```

Give **every invocation a new output directory**; create the parent, not the leaf. These are separate, manual preflight invocations: unlike the named-fixture launcher, this launcher does not rerun the full `--check` when you omit that flag for a live run. A preflight is not an answer-quality measurement. If isolation or the active-tool check fails, fix the setup; do not score that run.

In `--check` mode `auth_file` may point to a private file containing just `{}`. The sandbox gets neither credentials nor a network relay. It checks the mounts and Pi’s active tool list, and the treatment runs a direct read-only count against the database. This validates the wiring, not model behavior. The launcher currently pins `openai-codex/gpt-6.2-sol` with medium thinking in both arms.

For development, run `pnpm run check:python` from the repo root with Ruff and BasedPyright on your PATH. This lints the harness, type-checks it against Python 3.9 and runs its offline TLS tests. To install the tested tools in a private virtualenv:

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install ruff==0.17.6 basedpyright==1.40.2
pnpm run check:python
```

`node --test tests/isolated-harness.test.mjs` separately exercises launcher failure paths with synthetic fixtures and a mocked process boundary. Neither suite needs credentials or starts a model turn.

## Run only when requested

First approve the evidence the model may see in both arms. With the same `cfg` and `out` as above:

```sh
question='Why did the team choose this approach, and what did they verify before calling it done?'
python3 -m benchmarks.isolated.run control   --config "$cfg" --output "$out/control"   --question "$question"
python3 -m benchmarks.isolated.run treatment --config "$cfg" --output "$out/treatment" --question "$question"
```

These commands use the provider and may cost money. Keep outputs private. Do not retry in a used directory, help one arm mid-turn, or substitute an earlier transcript for a fresh session. See the [benchmark protocol](../../docs/retrieval-benchmark-protocol.md) for the optional disposable live tool-call probe. Score first turns from each arm’s `sessions/` directory using the [standard report](../../docs/retrieval-report-template.md#counting-rules-pi-and-opencode); keep the separate check and scored output directories private.

**Scope:** the restricted network setup targets the Pi OpenAI Codex provider. Capture and semantic question embedding stay off. Other providers, semantic-search comparisons, and comparisons between Weft versions need an appropriate separately verified setup; do not loosen the network rules to make a run pass.
