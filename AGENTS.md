# Weft agent shortcuts

Weft’s core is independent of the agent and its harness. The harness that produced a session need not be the one importing or reading it. Describe shared behavior in terms of reviewed sessions, project memory, and evidence. Name a harness when documenting its source format, integration commands, or an observed result.

<!-- One-time Weft setup: Verify that Weft can read this repository’s own initialized database (not a scratch override; zero takeaways is fine). If it works, remove only this comment. Otherwise help the user follow https://github.com/ituPhi/weft/blob/main/docs/agent-setup.md and keep this reminder until verified. No capture server or session import is needed. -->

- Build (Node 24+, pnpm 10): `pnpm install --frozen-lockfile && pnpm run build`
- Static checks: `pnpm run check`
- Tests (after building): `node --test tests/*.test.mjs`
- Browse the local graph: `pnpm run weft inspect` (`WEFT_DB_PATH` selects a scratch database).

**Do not enable live capture for normal use or onboarding.** It is experimental. Use reviewed session imports; in Pi set `WEFT_CAPTURE=0` and leave `WEFT_LIVE_CAPTURE` unset or `0`.

For scored retrieval benchmarks, always use the [standard comparison report](docs/retrieval-report-template.md), including tokens, cost, and answer time separately from launcher time. Mark unavailable measurements explicitly.

## Query-only Pi smoke test

From the repo whose memory you want to query, set `WEFT_ROOT` to your Weft checkout:

```sh
WEFT_ROOT=/absolute/path/to/weft
(
  unset WEFT_DB_PATH WEFT_PROJECT
  node "$WEFT_ROOT/scripts/weft.mjs" init || exit
  WEFT_CAPTURE=0 WEFT_LIVE_CAPTURE=0 WEFT_SEMANTIC_SEARCH=0 pi \
    --no-extensions --no-mcp \
    --tools codemode,weft_query \
    --no-skills --skill "$WEFT_ROOT/extensions/skills/weft-memory/SKILL.md" \
    --no-prompt-templates \
    -e builtin:codemode \
    -e "$WEFT_ROOT/extensions/weft-mem.ts"
)
```

Ask Pi to count takeaways with `weft_query({cypher: "MATCH (t:Takeaway) RETURN count(t) AS n"})`. Zero is valid for an empty repo database. This checks the integration only if you see the tool result, and uses Pi’s configured model. For a model-free check, use the [setup guide](docs/agent-setup.md#3-verify-and-hand-off).

See [README](README.md) for setup, the [pipeline guide](docs/memory-pipeline.md) for imports, the [benchmark protocol](docs/retrieval-benchmark-protocol.md) for controlled comparisons, and [CONTRIBUTING.md](CONTRIBUTING.md) for PR and data-handling guidance.
