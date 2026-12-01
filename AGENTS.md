# Weft agent shortcuts

- Build (Node 24+, pnpm 10): `pnpm install --frozen-lockfile && pnpm run build`
- Static checks: `pnpm run check`
- Tests (after building): `node --test tests/*.test.mjs`
- Browse the local graph: `pnpm run weft inspect` (`WEFT_DB_PATH` selects a scratch database).

## Query-only Pi smoke test

From the repo whose memory you want to query, set `WEFT_ROOT` to your Weft checkout:

```sh
WEFT_ROOT=/absolute/path/to/weft
node "$WEFT_ROOT/scripts/weft.mjs" init
WEFT_CAPTURE=0 pi \
  --no-extensions --no-mcp \
  --tools codemode,weft_query \
  --no-skills --skill "$WEFT_ROOT/extensions/skills/weft-memory/SKILL.md" \
  --no-prompt-templates \
  -e builtin:codemode \
  -e "$WEFT_ROOT/extensions/weft-mem.ts"
```

See [README](README.md) for setup, the [pipeline guide](docs/memory-pipeline.md) for imports, the [benchmark protocol](docs/retrieval-benchmark-protocol.md) for controlled comparisons, and [CONTRIBUTING.md](CONTRIBUTING.md) for PR and data-handling guidance.
