# Weft

A standalone local memory experiment for existing agent harnesses, starting with Pi. Weft currently stores human and assistant messages sent to a local HTTP endpoint. An opt-in Pi extension forwards new session messages. Memory extraction and recall are not implemented yet.

## Try it locally

With Node.js 24 or newer:

```sh
npm ci
npm run dev
```

`npm run dev` builds Weft and starts the server. The server prints its address and binds to `127.0.0.1`. The default port is `3847` (override with `WEFT_PORT`). The development database is `.local/weft.lbdb`. It persists across restarts and `.local/` is ignored by Git. On startup Weft prints the absolute path and checks the schema version. It initializes an empty database as v1 but does not upgrade or reset an existing database.

If your development file predates schema versioning, stop Weft and move that file to an unused backup path (for example, `mv -n .local/weft.lbdb .local/weft-unversioned.lbdb`). Then `npm run dev` can create an empty v1 file at the usual path. This preserves the old file; it does not import old messages.

From another terminal, run this twice:

```sh
curl -sS http://127.0.0.1:3847/messages \
  -H 'Content-Type: application/json' \
  -d '{"sessionId":"demo","entryId":"1","project":"weft","role":"user","timestamp":"2026-01-01T00:00:00Z","text":"Hello, Weft"}'
```

Both requests should return `{"ok":true}`. Inspect the database from the repo root with the matching LadybugDB CLI (`lbug` 0.22.3):

```sh
lbug --read_only .local/weft.lbdb <<'CYPHER'
MATCH (m:Message)
RETURN m.sessionId, m.entryId, m.role, m.text
ORDER BY m.timestamp DESC
LIMIT 10;
CYPHER
```

The `demo` session should have one row: the first write wins for each `(sessionId, entryId)` pair. Rerun the command to check for new writes.

## Capture a test Pi session

Leave `npm run dev` running on its default port (`3847`). In a second terminal at the repo root, explicitly load the extension:

```sh
pi --no-extensions -e ./extensions/weft-capture.ts
```

Use a fake prompt, then keep Pi open while you rerun the read-only query above. Look for a `user` row and an `assistant` row with the same `sessionId`. This launch opts Pi into saving new text from persistent sessions it opens; exit to stop capture. Existing session history, ephemeral sessions (`--no-session`), tool data, images, and hidden reasoning are not sent. Delivery is best effort: this version does not retry or wait for pending requests on exit.

## Replay a saved Pi session

Keep real transcripts under `.local/fixtures/`, which Git ignores. Replay writes real message text, so use a separate scratch database and port, not your development or capture database:

```sh
npm run build
WEFT_PORT=3848 WEFT_DB_PATH="$(mktemp -d)/replay.lbdb" node dist/index.js
```

Then, from another terminal, point the script at one local JSONL file:

```sh
node scripts/replay-session.mjs .local/fixtures/ketzai-changelog.jsonl 3848
```

The fixture is local only and is not included in Git. The script follows the branch ending at the last recorded entry by default; pass an entry ID as the last argument to pick a different endpoint in the conversation. It sends user and assistant text in order, preserving the original IDs and timestamps. It stops at the first failed request; rerunning against the same database does not duplicate accepted entries.
