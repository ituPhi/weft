# Run a named retrieval benchmark

Use `bench` to run the same reviewed fixture with Pi or OpenCode, without Weft (`none`) or with a selected built Weft checkout (`current` or `candidate`). Each invocation gets a fresh sandbox and a fresh output path. This is an experiment launcher, not an importer, scorer, or general sandbox for untrusted code.

From the Weft checkout, `pnpm run weft bench open reviewed-demo --harness opencode --setup current` opens a fresh interactive session after the one-time catalog setup below. `weft bench` and `python3 -m benchmarks.isolated.bench` use the same launcher.

## Prepare a private catalog

- Use Linux with Python 3.9+, working unprivileged Bubblewrap (`bwrap`), a pinned Node 24+ runtime directory containing `bin/node`, and the harness runtime (OpenCode 1.18.27, or a pinned Pi release). For Pi, point to the release directory containing `node_modules/.bin/pi`; for OpenCode, point to the executable. Build each Weft treatment checkout with `pnpm install --frozen-lockfile && pnpm run build`.
- Make frozen **copies** of project source and (for treatment) a closed, checkpointed Weft database without a WAL. Never use the active checkout or a live database. Review hidden files, links, and transcripts. Exclude `.git`, harness config, extensions, skills, hooks, secrets (including `.env`), answer keys, and prior run outputs. Use a source-only snapshot with no session exports or copied transcript files. Neither arm mounts historical transcripts. Only a Weft-enabled setup receives the graph. Do not treat the catalog as a content sanitizer.
- From the Weft repo root, copy [`bench.example.json`](bench.example.json) to `.local/bench/bench.json` and replace the placeholder paths with absolute paths. Keep the real catalog and data under Git-ignored `.local/` or in a private location outside checkouts. The sandbox gets a temporary, read-only Git repo; its graph copy is discarded when the run exits. No graph is installed in the real repo’s `.git`. Use `--config /absolute/path/to/bench.json` to select another private catalog.
- Name each fixture under `fixtures`. `project_snapshot` is the host source directory, an old catalog’s optional `history` directory stays private and is never mounted, and `project` is an absolute **sandbox** path, such as `/workspace/demo`. `project_key` is the exact source key recorded in the database, not the sandbox path. Require a single-project snapshot matching the launcher's supported Weft schema, with at least one cited takeaway. Staging remaps project keys only in a private copy. Set `database` and `project_key` for treatment, either on the fixture or via setup overrides. If the fixture supplies a database, `none` passes its path for isolation checks, not as a control mount.
- Define `current` and/or `candidate` under `setups` with `weft_root` and optional `database` and `project_key` overrides. The labels do not select versions automatically. Both harnesses default to semantic search for these setups. Set `"semantic_search": false` on a setup for graph-only retrieval (including older graph-only builds). `none` never loads Weft. Under `runtimes` set `node_runtime` and the desired harness path (`pi_release` or `opencode_binary`).
- For live Pi, set `auth.pi` to a dedicated Pi JSON auth file containing an `openai-codex` OAuth entry. For live OpenCode, set `auth.opencode` to a dedicated plain-text OpenAI API key file (mode `0600`); semantic Pi also uses this file for embeddings, separately from OAuth. Semantic Pi adds only `api.openai.com` to its existing Codex relay; OpenCode uses its existing OpenAI relay and key in either mode. Use least-privilege credentials and never put them inside a fixture or directly in the catalog. Offline checks do not resolve or load auth files; use `"auth": {}` for a check-only catalog.

## Check offline first

```sh
python3 -m benchmarks.isolated.bench check reviewed-demo --harness pi --setup none
python3 -m benchmarks.isolated.bench check reviewed-demo --harness pi --setup current
python3 -m benchmarks.isolated.bench check reviewed-demo --harness opencode --setup candidate
```

`check` runs only the offline preflight. Both `open` and `run` automatically run preflight before starting the live session; the separate `check` commands are an optional dry run. Preflight is not a live model turn or an answer-quality measurement. It checks that a semantic setup's selected build exposes the query and advertises that it needs an API key; it does not send a question, authenticate, or test embedding quality. If it fails, fix the inputs or the sandbox setup before launching. The launcher prints the fresh result path under `.local/bench/outputs/`; keep results private even when a run fails. Nothing is staged in the source snapshot or the Weft checkout's tracked paths. Do not reuse output as an input.

## Launch only after approving the data exposure

```sh
# Interactive sandboxed harness
python3 -m benchmarks.isolated.bench open reviewed-demo --harness pi --setup current

# One model turn, with no later hints
question='Why did the team choose this approach, and what did they verify before calling it done?'
python3 -m benchmarks.isolated.bench run reviewed-demo --harness opencode --setup none --question "$question"
python3 -m benchmarks.isolated.bench run reviewed-demo --harness opencode --setup current --question "$question"
```

`open` and `run` can use the configured provider and incur costs. The question and any source or retrieved graph evidence the model reads may be sent to that provider. When semantic search is enabled and the tool uses it, the search question also goes to OpenAI for embedding. A sandbox limits host access; it does not make model-visible data private from the provider. Use trusted runtimes, Weft builds, and reviewed frozen inputs. Do not enable live capture.

The sandbox does not inherit your host Weft model configuration. Choosing an Ollama profile for normal Weft use does not make a live benchmark local: sandboxed Weft uses its default hosted semantic profile, and harness inference is configured separately. Set `"semantic_search": false` for graph-only retrieval, or use `check` to keep the entire benchmark offline.

The stock launcher pins Pi to `openai-codex/gpt-6.2-sol` and OpenCode to `openai/gpt-4.1`; there is no `weft bench --model` option. [Benchmark 03](../../docs/retrieval-benchmarks.md#3-could-opencode-recover-why-a-team-rejected-a-proposed-fix-2026-12-02) records a one-off benchmark-only override, not a launcher feature. Compare setups within a harness first: across harnesses, the model and harness both change. Record exact input revisions, runtime versions, and questions. Passing preflight does not prove the model will use retrieval or give a better answer. For every scored `run` pair, time each launcher invocation separately and use the [standard comparison report](../../docs/retrieval-report-template.md). Read usage and answer time from the live session; do not include the preflight in those metrics. See the [benchmark protocol](../../docs/retrieval-benchmark-protocol.md) for evidence and scoring guidance. The [older Pi launcher](README.md) remains graph-only and has separate commands and config.

Run the synthetic end-to-end matrix with `python3 -m benchmarks.isolated.check_matrix` after building Weft and setting `WEFT_MATRIX_NODE_RUNTIME`, `WEFT_MATRIX_PI_RELEASE`, and `WEFT_MATRIX_OPENCODE_BINARY` to the installed runtime paths. It checks both harnesses in all three setups (no Weft, default semantic, and explicit graph-only) with no credentials and verifies the original fixture bytes are unchanged.

Offline CLI tests: `python3 -m unittest benchmarks.isolated.test_bench`. Fixture tests: `node --test benchmarks/isolated/fixture.test.mjs`.
