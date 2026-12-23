# Weft

Weft is local project memory for coding agents. Its import pipeline and graph are independent of the harness that produced a session. The current source readers turn Pi sessions and local OpenCode exports into takeaways linked to their source messages. Inspect the shared graph in a browser or query it from [Pi](#query-memory-from-pi) or [OpenCode](#query-memory-from-opencode).

## Example: which answer belongs in the help page?

You're updating the help page for Juniper, a fictional app. **How long can someone leave a draft unfinished?** In Monday’s session, you find this message:

> “My launch notes say unfinished drafts expire after 7 days.”

Would you publish **7 days**?

<details>
<summary>See what changed in Tuesday’s session</summary>

**30 days.** Weft keeps Tuesday’s takeaway as a correction to Monday’s, rather than silently replacing the old answer. Follow Tuesday’s citation and you can see why:

> “I checked the shipped release 1 configuration: draft retention was 30 days. My earlier note was wrong.”

Now you can write **30 days for release 1** and show where that number came from. Monday’s citation is still there if someone asks why the old help page said seven.

</details>

This is an illustrative example with synthetic messages, not a live model response. [Get started with your own project](#get-started).

| Operation                                         | What leaves your machine?                                                                                                                                                                                                                |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Offline import or graph inspection in the browser | Nothing. The importer and inspector operate locally.                                                                                                                                                                                     |
| In-agent Cypher or citation lookup                | Weft reads the database locally, but the harness may send returned rows or cited excerpts to the agent’s configured model.                                                                                                               |
| In-agent semantic search                          | If compatible takeaways are indexed, the query text goes to the configured embedding provider (OpenAI by default, or a local Ollama daemon). The harness may send results to its own model.                                              |
| Generate memory from real sessions                | After approval, reviewed inputs go to the selected provider for extraction, classification, embedding, and relationship judgments. With a trusted local Ollama daemon and its cloud features disabled, Weft's model requests stay local. |

Set `WEFT_SEMANTIC_SEARCH=0` before launching Pi or OpenCode to disable query embeddings. This does not stop the harness from sending tool results to its model. Use the local browser inspector to read excerpts without putting them in an agent conversation.

Use the [setup guide](docs/agent-setup.md) for real projects. Please don't post private sessions in public issues; see [security reporting](SECURITY.md). Weft is licensed under [Apache-2.0](LICENSE). See the [changelog](CHANGELOG.md) for what changed and the [release guide](docs/releases.md) for how to install a tagged source release. Weft is not published to npm.

## Find a past Pi conversation without importing it

Run `node scripts/weft.mjs sessions --help` for the [local session catalog](docs/session-catalog.md). Approve individual personal checkouts, search for an exchange, then use the result’s `ref` to check the surrounding messages. Verified Git worktrees can be searched together, but each must be approved separately. The catalog keeps searchable text in a private local cache until cleared. It does not launch Pi, call a model, or add anything to project memory.

## Retrieval benchmark #03: a decision missing from source alone

We asked two fresh OpenCode sessions why a team abandoned shard retries and what they did instead. Both had the same source snapshot and neither could browse raw transcripts. **OpenCode with Weft recovered both parts of the decision; source-only OpenCode found no record and declined to guess.** Weft fetched four original messages, but neither answer cited an original entry ID.

[![On one project decision, OpenCode with Weft recovered both facts while source-only OpenCode acknowledged the missing record. Both answered in about ten seconds.](docs/assets/retrieval-benchmark-03.svg)](docs/retrieval-benchmarks.md#3-could-opencode-recover-why-a-team-rejected-a-proposed-fix-2026-12-02)

Answer time was about **10 seconds** in both runs (10.03 s with Weft vs. 9.85 s with source alone), excluding launcher setup. Weft used more input tokens and had a higher reported turn cost ($0.0196 vs. $0.0085, excluding memory construction and query embedding). This was one question with one run per setup, not an average or a comparison against searching the same transcripts. See the [benchmark history and full reports](docs/retrieval-benchmarks.md), including earlier Pi comparisons with transcript access, or [run your own comparison](benchmarks/isolated/BENCH.md).

## Get started

**Keep live capture off. It is experimental and not ready for normal use.** Import reviewed, finished sessions instead. In Pi, set `WEFT_CAPTURE=0` and leave `WEFT_LIVE_CAPTURE` unset or `0`. OpenCode export/import does not use live capture.

**Using a coding agent?** Open it in the Git project you want Weft to remember and paste this:

> Set up Weft in this project. Follow https://github.com/ituPhi/weft/blob/main/docs/agent-setup.md. Verify local database access and show me how to inspect this repo’s memory. Leave capture off and don’t import my sessions.

The [agent setup guide](docs/agent-setup.md) covers installation, existing databases, and how to verify the result.

**Ready to import?** Give the agent this separate instruction:

> Help me import one finished session from this project (Pi or a local OpenCode export) using https://github.com/ituPhi/weft/blob/main/docs/agent-import.md. Help me choose it, prepare it locally, show me exactly what would be sent to which provider, and wait for my approval. Then help me inspect the takeaways and verify their citations in the database I choose.

For manual setup:

Requires Node.js 24 or newer and pnpm 10:

```sh
git clone https://github.com/ituPhi/weft.git
cd weft
pnpm install --frozen-lockfile
pnpm run build
pnpm run weft init
```

This creates an empty database for the current Git repo. To populate it, follow the [memory pipeline guide](docs/memory-pipeline.md): select and review Pi sessions or [local OpenCode exports](docs/memory-pipeline.md#import-a-local-opencode-export), generate cited takeaways, then import the graph. To see [how similar takeaways become linked](docs/memory-pipeline.md#how-similar-takeaways-become-linked), follow a takeaway from its embedding through local similarity ranking to the evidence check. Takeaways are useful even if no pair qualifies for a link. After import, [browse the evidence in your browser](#inspect-memory-in-a-browser) or query it from [Pi](#query-memory-from-pi) or [OpenCode](#query-memory-from-opencode). None of these require the capture server.

The database stays local. The hosted workflow is unchanged without a config file. See the [model configuration reference](docs/config.md) to choose profiles and models. To use Ollama for reviewed processing and embedding, see [configure Ollama](docs/agent-setup.md#optional-configure-ollama-for-weft). Reading a citation in the browser inspector is local; asking an agent to read it may put the excerpt into its model context. Keep exports, transcripts, and run outputs private under Git-ignored `.local/` directories; set `umask 077` before creating them.

To import OpenCode conversations, [export multiple sessions in batches](docs/memory-pipeline.md#export-multiple-sessions-at-once) with `node scripts/export-opencode-batches.mjs PROJECT NEW_OUTPUT`, review and redact the prepared transcripts, then use the same backfill and import as for Pi. A batch can mix both sources from the same exact checkout. The OpenCode query plugin only reads memory; it does not capture sessions. See the [OpenCode export steps](docs/memory-pipeline.md#import-a-local-opencode-export) for the preparation command and manifest.

### Use Weft in another Git repo

From the repo you want Weft to remember, run `node /absolute/path/to/weft/scripts/weft.mjs init` (or `weft init` if it’s on your PATH). The database is stored at `<git-common-dir>/weft/memory.lbdb`, outside tracked files. Linked worktrees share it; separate clones do not. An uninitialized repo does not fall back to another repo’s memory.

Plain `init` creates a schema-v10 database but does not upgrade existing ones. Stop database users and back up the database, then run `weft init --upgrade-v9` from the owning repo for v9 (use the matching `--upgrade-v7` or `--upgrade-v8` for those versions). To leave a legacy database untouched, import into a separate scratch database and point inspection at it with `WEFT_DB_PATH`.

## Developer experiment: smoke-test the capture server

Use an initialized disposable Git repo: this test writes a synthetic entry into its memory. Build Weft with `pnpm run build` in the Weft checkout. From the disposable repo, start the server on `127.0.0.1:3847`:

```sh
(unset WEFT_DB_PATH WEFT_PROJECT WEFT_PORT; node /absolute/path/to/weft/dist/index.js)
```

From the same disposable repo in another terminal, run this twice:

```sh
curl -sS http://127.0.0.1:3847/messages \
  -H 'Content-Type: application/json' \
  -d "$(node -e 'console.log(JSON.stringify({sessionId:"demo",entryId:"1",project:process.cwd(),role:"user",timestamp:"2026-01-01T00:00:00Z",text:"Hello, Weft"}))')"
```

Both requests should return `{"ok":true}`. Stop the capture server with Ctrl+C and wait for it to exit before opening the database with the matching LadybugDB CLI (`lbug` 0.22.3). From the same repo:

```sh
lbug --read_only "$(git rev-parse --path-format=absolute --git-common-dir)/weft/memory.lbdb" <<'CYPHER'
MATCH (m:Entry)
WHERE m.role IN ['user', 'assistant']
RETURN m.sessionId, m.entryId, m.role, m.text
ORDER BY m.timestamp DESC
LIMIT 10;
CYPHER
```

The `demo` session should have one row: the first write wins for each `(sessionId, entryId)` pair.

## Inspect memory in a browser

Run `pnpm run weft inspect` and open the printed `http://127.0.0.1:…` URL. From another Git repo, run `node /absolute/path/to/weft/scripts/weft.mjs inspect` there. Use the **Database** dropdown to switch between the repository database and `.lbdb` files in the launch directory or its `.local/` tree. To include files elsewhere, pass their paths at launch (for example, `pnpm run weft inspect /path/to/trial.lbdb`). The inspector opens the repository database by default when it exists; set `WEFT_DB_PATH` to open a different one first. Restart the inspector to pick up newly created files.

Click **Graph view** in the header for a database-wide map of sessions, takeaways, entries, and findings. Arrows show stored relationships, not inferred similarity. For a closer look, open a takeaway’s neighborhood. Follow a neighboring takeaway to recenter that map, select a cited message to read its evidence, or switch to **Details** for the text view. The capture smoke test saves messages but does not create takeaways. If you see no sessions or takeaways, check that you’ve imported a run into the database you’re browsing. Incoming and outgoing relationship links let you follow neighboring takeaways. The inspector is read-only, uses no external services, and closes the database after each request. If LadybugDB reports a lock, stop capture or import and reload. Stop the inspector with Ctrl+C.

## Development checks

Exploratory PRs are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution and data-handling guidelines.

- `pnpm run lint` checks for lint issues without changing files.
- `pnpm run format` formats JavaScript, TypeScript, JSON, and Markdown in place.
- `pnpm run check` checks formatting and lint, then type-checks the server and the Pi extension.

Biome respects `.gitignore`, so generated output and local data stay untouched.

## Import a processed run

Stop the server, build with `pnpm run build`, then run `node scripts/import-session-graph.mjs <run-directory>`. The importer reads the parent manifest, reviewed transcripts, original session metadata, per-session `result.json` plus `embeddings.json` for nonempty results, and `relationships.json`. If the run has one `after-links-*` directory, its per-session passages take precedence; multiple revision directories are rejected rather than guessed. Reimporting refreshes those passages without duplicating takeaways or citations. The batch writes in one transaction. Open the database read-only and try:

```cypher
MATCH (s:Session)-[:HAS_TAKEAWAY]->(t:Takeaway)-[:CITES]->(e:Entry)
RETURN s.id, t.text, e.entryId LIMIT 5;
```

## Query memory from OpenCode

Install Weft’s dependencies with `pnpm install --frozen-lockfile` in the Weft checkout. From the target Git checkout, run `node /absolute/path/to/weft/scripts/weft.mjs init` if its memory database is not already initialized (build Weft first). Add the plugin’s **absolute file URL** to the target project’s `opencode.json`. Merge the entry with any existing plugins; don’t commit a machine-specific path to a shared configuration. For example:

```json
{
  "plugin": [
    "file:///absolute/path/to/weft/extensions/opencode/weft-plugin.mjs"
  ]
}
```

Start a **new** OpenCode session in that project (without `--pure`). Ask it to call `weft_query` with `{"cypher":"MATCH (t:Takeaway) RETURN count(t) AS n"}`. Zero is valid for a newly initialized repository. To verify an actual claim, find a relevant takeaway with `MATCH (t:Takeaway) RETURN t.id, t.text LIMIT 5`, then call `weft_query` with `{"evidenceFor":["<returned takeaway ID>"]}` and inspect the cited session, entry and excerpt. Empty arguments return the shared memory guide.

The plugin resolves memory from the session directory, including linked worktrees. It rejects scratch database overrides: unset `WEFT_DB_PATH` and `WEFT_PROJECT` before launching. Cypher and evidence lookups are local. [Semantic search](#semantic-search-in-pi-and-opencode) uses the configured embedding provider (without a config file, OpenAI when `OPENAI_API_KEY` is available); set `WEFT_SEMANTIC_SEARCH=0` before launching to disable query embeddings. The plugin does not write memory or capture turns. Tool results enter the OpenCode conversation and may be sent to the agent's configured model. To verify the integration without model credentials, run the [isolated runtime smoke test](tests/opencode-query-smoke/README.md) for OpenCode 1.18.27.

## Query memory from Pi

From the repository whose memory you want to read, launch Pi with the extension and its tools active (no capture server required). Set `WEFT_ROOT` to the Weft installation, not the target project:

```sh
WEFT_ROOT=/absolute/path/to/weft
(unset WEFT_DB_PATH WEFT_PROJECT; WEFT_CAPTURE=0 WEFT_LIVE_CAPTURE=0 pi \
  --no-extensions --tools +codemode \
  -e builtin:codemode -e "$WEFT_ROOT/extensions/weft-mem.ts")
```

The extension also loads the Weft memory skill. `weft_query` is a Pi tool used through codemode, not a shell command. For a smoke test try `text(await tools.weft_query({cypher: "MATCH (t:Takeaway) RETURN count(t) AS n"}))` in codemode. In Cypher mode it accepts one `MATCH` query, opens the current repository’s initialized database read-only for each call, and returns up to 50 rows within a 24 KB row-data budget. Override the file with `WEFT_DB_PATH`. Keep `WEFT_CAPTURE=0` for normal use.

## Semantic search in Pi and OpenCode

**Embedding new takeaways is required; embedding a search question is optional.** Approved processing embeds each takeaway’s exact text using the selected model. Without a config file, that is OpenAI `text-embedding-3-small`; the [Ollama profile](docs/agent-setup.md#optional-configure-ollama-for-weft) uses a local embedding model instead. Use a separate database when switching embedding spaces; imports reject incompatible mixtures. No automatic re-embedding occurs.

Both integrations send a semantic query's text to the selected embedding provider only when the project has compatible indexed takeaways. Coverage reports compatible `indexed` and project `total`; a new database reports `indexed: 0, total: 0`. Hosted semantic mode requires `OPENAI_API_KEY`. Starting a session does not embed a question. Weft does not persist search text; harness logging is separate. Set `WEFT_SEMANTIC_SEARCH=0` before launch to opt out. Local Cypher and citation lookups do not need an embedding key, though their results may appear in the agent’s model context.

To repair an older database containing unembedded takeaways, put only the approved IDs in a JSON array (for example `["demo/takeaway-1"]`), then run:

```sh
node --env-file-if-exists=.env scripts/index-takeaways.mjs .local/approved-ids.json
```

For an existing schema-v6 database, stop writers, make a backup, and test the upgrade by reimporting a matching run into a copy of the database. Set `RUN_DIR` to that run and `DB_COPY` to the database copy, then run from the Weft checkout:

```sh
node scripts/import-session-graph.mjs "$RUN_DIR" "$DB_COPY" --upgrade-v6
```

Verify the imported sessions and citations before using the upgraded copy, and index any remaining unembedded takeaways only with approval. New databases use v10 directly. No `INSTALL vector` is needed for this exact-search implementation.

Normal scope is the Git common directory resolved from Pi’s working directory. The original checkout path remains on `Session.cwd`. For legacy or synthetic fixtures only, set `WEFT_DB_PATH` and `WEFT_PROJECT` explicitly to query a particular file and stored project. Hits are starting points: pass one to five chosen IDs to `weft_query({evidenceFor: [hit.takeawayId]})` for local, project-scoped cited excerpts. This mode needs neither embeddings nor an API key. Raw `cypher` remains available for exploration.

## Live capture → Luna findings → Sol drafts

This unfinished experiment is for deliberate development tests only. Do not enable it during setup or import. See [live findings](docs/live-findings.md) for test-only instructions. It does not require the capture server and does not import historical sessions. For experiments with links between imported sessions, see [linking experiments](docs/linking-experiments.md).

## Developer experiment: capture a synthetic Pi session

For this test only, start the HTTP capture server from the Weft checkout with a private scratch database. Port `3847` must be free: the Pi extension sends to that port.

```sh
CAPTURE_DB="$(mktemp -d)/capture.lbdb"
printf '%s\n' "$CAPTURE_DB"
WEFT_DB_PATH="$CAPTURE_DB" WEFT_PORT=3847 pnpm run dev
```

From a second terminal in the Weft checkout, set `CAPTURE_DB` to the path printed above and start a new, persistent Pi session. Select HTTP capture explicitly, not the live inbox:

```sh
(unset WEFT_PROJECT; WEFT_DB_PATH="$CAPTURE_DB" WEFT_CAPTURE=1 WEFT_LIVE_CAPTURE=0 \
  WEFT_SEMANTIC_SEARCH=0 pi --no-extensions -e ./extensions/weft-mem.ts)
```

Use only a fake prompt; Pi sends it to its configured model. Wait for the assistant reply and allow time for capture requests to finish while Pi and the server are both running. Delivery is best effort: Pi does not retry or wait for pending requests on exit. Exit Pi, stop the server with Ctrl+C, and wait for it to exit and release the database lock. Then rerun the [read-only capture query above](#developer-experiment-smoke-test-the-capture-server), replacing the repository database path with `"$CAPTURE_DB"`. Look for a `user` row and an `assistant` row with the same `sessionId`. Existing session history, ephemeral sessions (`--no-session`), tool data, images, and hidden reasoning are not captured.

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
