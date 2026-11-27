# Weft

Weft gives Pi a local memory of selected sessions. It turns reviewed conversations into short passages and takeaways that point back to their sources. A fresh Pi session can search that graph and read the evidence itself.

**[How memory works: from session to cited answer](docs/memory-pipeline.md)** — the pipeline in two diagrams, with commands for each stage. See [live linking experiments](docs/linking-experiments.md) for how the earlier shortlist compares with judging every eligible pair, and what we verified in the database.

## Try it locally

With Node.js 24 or newer and pnpm 10:

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

`pnpm run dev` builds Weft and starts the server. The server prints its address and binds to `127.0.0.1`. The default port is `3847` (override with `WEFT_PORT`). The development database is `.local/weft.lbdb`. It persists across restarts and `.local/` is ignored by Git. On startup Weft prints the absolute path and checks the schema version. It initializes an empty database as schema v7 but does not upgrade or reset an existing database.

If your default database is v3 or older, leave it untouched. To use a separate schema-v7 file, run `export WEFT_DB_PATH="$PWD/.local/weft-schema7.lbdb"` from the Weft repo before starting the server or Pi. Use the same absolute path for import and inspection. Since v4, Weft stores `Takeaway.entities` and `Takeaway.openQuestions` as string lists; re-extract in a fresh approved run rather than inventing missing annotations.

From another terminal, run this twice:

```sh
curl -sS http://127.0.0.1:3847/messages \
  -H 'Content-Type: application/json' \
  -d '{"sessionId":"demo","entryId":"1","project":"weft","role":"user","timestamp":"2026-01-01T00:00:00Z","text":"Hello, Weft"}'
```

Both requests should return `{"ok":true}`. Inspect the database from the repo root with the matching LadybugDB CLI (`lbug` 0.22.3):

```sh
lbug --read_only "${WEFT_DB_PATH:-.local/weft.lbdb}" <<'CYPHER'
MATCH (m:Entry)
WHERE m.role IN ['user', 'assistant']
RETURN m.sessionId, m.entryId, m.role, m.text
ORDER BY m.timestamp DESC
LIMIT 10;
CYPHER
```

The `demo` session should have one row: the first write wins for each `(sessionId, entryId)` pair. Rerun the command to check for new writes.

## Development checks

- `pnpm run lint` checks for lint issues without changing files.
- `pnpm run format` formats JavaScript, TypeScript, JSON, and Markdown in place.
- `pnpm run check` checks formatting and lint, then type-checks the server and the Pi extension.

Biome respects `.gitignore`, so generated output and local data stay untouched.

## Import a processed run

Stop the server, build with `pnpm run build`, then run `node scripts/import-session-graph.mjs <run-directory> "${WEFT_DB_PATH:-.local/weft.lbdb}"`. The importer reads the parent manifest, reviewed transcripts, original session metadata, per-session `result.json`, and `relationships.json`. If the run has one `after-links-*` directory, its per-session passages take precedence; multiple revision directories are rejected rather than guessed. Reimporting refreshes those passages without duplicating takeaways or citations. The batch writes in one transaction. Open the database read-only and try:

```cypher
MATCH (s:Session)-[:HAS_TAKEAWAY]->(t:Takeaway)-[:CITES]->(e:Entry)
RETURN s.id, t.text, e.entryId LIMIT 5;
```

## Query memory from Pi

From the repo root, launch the `weft-mem` extension in query-only mode (no capture server required):

```sh
WEFT_CAPTURE=0 pi --no-extensions -e builtin:codemode -e ./extensions/weft-mem.ts
```

Ask Pi to use `weft_query` through codemode. It accepts one Cypher `MATCH` query, opens `.local/weft.lbdb` read-only for each call, and returns up to 50 rows within a 24 KB row-data budget. Override the file with `WEFT_DB_PATH`. To also capture this session, start `pnpm run dev` and omit `WEFT_CAPTURE=0`.

## Optional semantic search

Build with `pnpm run build` first. Index explicitly approved takeaway IDs in a schema-v7 database. Indexing sends their text to OpenAI; normal import, capture and Cypher queries do not generate embeddings. With `OPENAI_API_KEY` available, set `WEFT_SEMANTIC_SEARCH=1` when launching Pi to enable `weft_query({query: "Did anonymous users lose their work?"})`. No change to the Pi tool allowlist is needed. This mode sends the search question to OpenAI; Weft does not persist it. Pi session logging is separate.

To index, put only the approved IDs in a JSON array (for example `["demo/takeaway-1"]`), then run:

```sh
node --env-file-if-exists=.env scripts/index-takeaways.mjs "$WEFT_DB_PATH" .local/approved-ids.json
```

For an existing schema-v6 database, stop writers and reimport a matching run against a backup copy with `--upgrade-v6` before indexing. New databases use v7 directly. No `INSTALL vector` is needed for this exact-search implementation.

Scope defaults to Pi's working directory. Set `WEFT_PROJECT` to the absolute project path stored on the imported sessions if searching from another checkout. Hits are starting points: pass one to five chosen IDs to `weft_query({evidenceFor: [hit.takeawayId]})` for local, project-scoped cited excerpts. This mode needs neither embeddings nor an API key. Raw `cypher` remains available for exploration.

## Capture a test Pi session

Leave `pnpm run dev` running on its default port (`3847`). In a second terminal at the repo root, explicitly load the extension:

```sh
pi --no-extensions -e ./extensions/weft-mem.ts
```

Use a fake prompt, then keep Pi open while you rerun the read-only query above. Look for a `user` row and an `assistant` row with the same `sessionId`. This launch opts Pi into saving new text from persistent sessions it opens; exit to stop capture. Existing session history, ephemeral sessions (`--no-session`), tool data, images, and hidden reasoning are not sent. Delivery is best effort: this version does not retry or wait for pending requests on exit.

## Replay a saved Pi session

Keep real transcripts under `.local/fixtures/`, which Git ignores. Replay writes real message text, so use a separate scratch database and port, not your development or capture database:

```sh
pnpm run build
WEFT_PORT=3848 WEFT_DB_PATH="$(mktemp -d)/replay.lbdb" node dist/index.js
```

Then, from another terminal, point the script at one local JSONL file:

```sh
node scripts/replay-session.mjs .local/fixtures/ketzai-changelog.jsonl 3848
```

The fixture is local only and is not included in Git. The script follows the branch ending at the last recorded entry by default; pass an entry ID as the last argument to pick a different endpoint in the conversation. It sends user and assistant text in order, preserving the original IDs and timestamps. It stops at the first failed request; rerunning against the same database does not duplicate accepted entries.
