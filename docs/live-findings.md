# Live findings: save evidence first, draft later

**Status: experimental, not ready for normal use. Keep capture off.** For everyday use, set `WEFT_CAPTURE=0` in Pi, leave `WEFT_LIVE_CAPTURE` unset or `0`, and [import reviewed, finished sessions](memory-pipeline.md) instead. The commands below are only for someone explicitly testing capture, not for onboarding.

This is the **live** experiment. It starts at the end of a new Pi turn; it is not a command to index a directory of historical sessions. Pi does not choose whether to call a memory tool. The extension queues local input, and a separate worker does the model work. The historical importer and the read-only `weft_query` tool keep their own jobs.

```text
Pi finishes a turn → local inbox (no model call)
review and approve one packet → Luna → entry judgments + supported links
pending finding → Cypher reads its evidence → approve → Sol draft or decline
```

## Developer test only: use a disposable repository and synthetic conversation

Build Weft with `pnpm run build`. Run these commands from the Git repository whose memory you want to use. Set `WEFT` to the absolute path of the Weft checkout. Stop any writer, including the legacy capture server, before opening the repo database with the worker.

```sh
node "$WEFT/scripts/weft.mjs" init
env -u WEFT_CAPTURE -u WEFT_DB_PATH WEFT_LIVE_CAPTURE=1 pi --no-extensions -e "$WEFT/extensions/weft-mem.ts"
```

The worker expects schema v10. For v7, v8, or v9, stop database users, back up the database, and explicitly use `init --upgrade-v7`, `init --upgrade-v8`, or `init --upgrade-v9` to match its current version. The Ollama profile is for reviewed processing and semantic query embeddings, not this live experiment. Capture in a persistent Pi session. `WEFT_CAPTURE=0` takes precedence over `WEFT_LIVE_CAPTURE=1`, and a `WEFT_DB_PATH` override also prevents live inbox capture. Unsetting only `WEFT_LIVE_CAPTURE` is not a safe way to turn capture off: without `WEFT_CAPTURE=0`, the extension can fall back to legacy capture. Using the live inbox does not implicitly approve uploads. The inbox lives in the repository's common Git directory, so linked worktrees share it. Each packet contains the completed turn and at most two earlier turns on the same branch. The inbox currently keeps the first completion for a given session and user entry; regenerating a reply to that same user entry does not replace it. Queuing is best-effort if Pi exits immediately. Treat its files as private: pattern redaction is not a privacy guarantee. Preview the current turn **and** its earlier context before approving.

```sh
inbox="$(git rev-parse --path-format=absolute --git-common-dir)/weft/inbox"
ls "$inbox"
# Inspect the chosen packet locally first; set packet to its actual path.
node "$WEFT/scripts/live-memory.mjs" classify "$packet" --approve
node "$WEFT/scripts/live-memory.mjs" pending
# pending lists up to ten. Preview one exact pending ID (shell-quote IDs).
node "$WEFT/scripts/live-memory.mjs" pending "$id"
# Review its evidence before sending it to Sol.
node "$WEFT/scripts/live-memory.mjs" draft "$id" --approve
```

Only the last command requests a Sol draft. Luna and Sol use `OPENAI_API_KEY`. Model access and retries can cost money. Retrying a completed finding doesn't create another draft. Keep the database and its sibling `live-receipts` together when backing up or restoring; receipts checkpoint approved classification work. There is no unattended upload daemon: run the commands explicitly in a separate process. Neither approving a Luna packet nor approving a draft publishes a takeaway or generates an embedding.

## What goes into the graph?

`Entry` is the source; `Finding` is a model's interpretation. A finding can cite one entry or a pair. A supported pair also has a directed `RELATED_TO` from the later entry to the earlier entry, with the relationship judgment and classifier version. It is **not** one of the evidence-checked edges between permanent takeaways.

For example, this read-only query shows which later message Luna associated with which earlier message. `r.judgment` is JSON containing the choice and probabilities; `r.version` identifies the classifier. Use `pending` for Sol’s approved text rather than fetching raw `Entry.text` yourself.

```cypher
MATCH (later:Entry)-[r:RELATED_TO]->(earlier:Entry)
RETURN later.sessionId, later.entryId, r.relation, earlier.entryId, r.version
LIMIT 10
```

A **pending** finding has a positive decision, constraint or observed-result signal. A relationship alone isn't enough. An open question can be recorded without waking Sol; the worker does not have to invent a second entry for a standalone constraint. Probabilities describe classifier outputs, not truth.

The small interface between the models is the evidence packet: project, session, version, finding ID, judgment, and reviewed sources with IDs. Sol should describe only what those sources establish. A saved assistant claim is not a verified tool result. A draft must cite its own evidence and cannot become a searchable takeaway merely by finishing the job.
