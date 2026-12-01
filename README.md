# Weft

Weft gives Pi a local memory of selected sessions. It turns reviewed conversations into short passages and takeaways that point back to their sources. A fresh Pi session can search that graph and read the evidence itself.

**[How memory works: from session to cited answer](docs/memory-pipeline.md)** — the pipeline in two diagrams, with commands for each stage. See [live linking experiments](docs/linking-experiments.md) for how the earlier shortlist compares with judging every eligible pair, and what we verified in the database.

## Try it locally

With Node.js 24 or newer and pnpm 10:

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm run weft init
pnpm run dev
```

`pnpm run dev` builds Weft and starts the server. The server prints its address and binds to `127.0.0.1`. The default port is `3847` (override with `WEFT_PORT`). `weft init` creates a schema-v8 database under `<git-common-dir>/weft/memory.lbdb`, outside tracked files. From another Git repo, run `node /absolute/path/to/weft/scripts/weft.mjs init` there (or `weft init` if the CLI is on PATH). Start its capture server from that repo with `node /absolute/path/to/weft/dist/index.js`, not from the Weft installation. Main, linked worktrees and their subdirectories share memory; separate clones do not. Normal access to an uninitialized repo fails rather than silently opening another repo’s database. Plain init does not upgrade existing files. For an existing v7 repo database, stop writers, back it up, then run `weft init --upgrade-v7` from that repo.

If your default database is v3 or older, leave it untouched. To use a separate fresh scratch file, run `export WEFT_DB_PATH="$PWD/.local/weft-schema8.lbdb"` from the Weft repo before starting the server or Pi. Use the same absolute path for import and inspection. Since v4, Weft stores `Takeaway.entities` and `Takeaway.openQuestions` as string lists; re-extract in a fresh approved run rather than inventing missing annotations.

From another terminal, run this twice:

```sh
curl -sS http://127.0.0.1:3847/messages \
  -H 'Content-Type: application/json' \
  -d "$(node -e 'console.log(JSON.stringify({sessionId:"demo",entryId:"1",project:process.cwd(),role:"user",timestamp:"2026-01-01T00:00:00Z",text:"Hello, Weft"}))')"
```

Both requests should return `{"ok":true}`. Inspect the database from the repo root with the matching LadybugDB CLI (`lbug` 0.22.3):

```sh
lbug --read_only "$(git rev-parse --path-format=absolute --git-common-dir)/weft/memory.lbdb" <<'CYPHER'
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

Stop the server, build with `pnpm run build`, then run `node scripts/import-session-graph.mjs <run-directory>`. The importer reads the parent manifest, reviewed transcripts, original session metadata, per-session `result.json`, and `relationships.json`. If the run has one `after-links-*` directory, its per-session passages take precedence; multiple revision directories are rejected rather than guessed. Reimporting refreshes those passages without duplicating takeaways or citations. The batch writes in one transaction. Open the database read-only and try:

```cypher
MATCH (s:Session)-[:HAS_TAKEAWAY]->(t:Takeaway)-[:CITES]->(e:Entry)
RETURN s.id, t.text, e.entryId LIMIT 5;
```

## Query memory from Pi

From the repo root, launch the `weft-mem` extension in query-only mode (no capture server required):

```sh
WEFT_CAPTURE=0 pi --no-extensions -e builtin:codemode -e ./extensions/weft-mem.ts
```

Ask Pi to use `weft_query` through codemode. It accepts one Cypher `MATCH` query, opens the current repository’s initialized database read-only for each call, and returns up to 50 rows within a 24 KB row-data budget. Override the file with `WEFT_DB_PATH`. To also capture this session, start `pnpm run dev` and omit `WEFT_CAPTURE=0`.

## Optional semantic search

Build with `pnpm run build` first. Index explicitly approved takeaway IDs in a current-schema database. Indexing sends their text to OpenAI; normal import, capture and Cypher queries do not generate embeddings. With `OPENAI_API_KEY` available, set `WEFT_SEMANTIC_SEARCH=1` when launching Pi to enable `weft_query({query: "Did anonymous users lose their work?"})`. No change to the Pi tool allowlist is needed. This mode sends the search question to OpenAI; Weft does not persist it. Pi session logging is separate.

To index, put only the approved IDs in a JSON array (for example `["demo/takeaway-1"]`), then run:

```sh
node --env-file-if-exists=.env scripts/index-takeaways.mjs .local/approved-ids.json
```

For an existing schema-v6 database, stop writers and reimport a matching run against a backup copy with `--upgrade-v6` before indexing. New databases use v8 directly. No `INSTALL vector` is needed for this exact-search implementation.

Normal scope is the Git common directory resolved from Pi’s working directory. The original checkout path remains on `Session.cwd`. For legacy or synthetic fixtures only, set `WEFT_DB_PATH` and `WEFT_PROJECT` explicitly to query a particular file and stored project. Hits are starting points: pass one to five chosen IDs to `weft_query({evidenceFor: [hit.takeawayId]})` for local, project-scoped cited excerpts. This mode needs neither embeddings nor an API key. Raw `cypher` remains available for exploration.

## Live capture → Luna findings → Sol drafts

See [live findings](docs/live-findings.md) for the opt-in path. It does not require the capture server and does not import historical sessions.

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
