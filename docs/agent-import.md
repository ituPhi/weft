# Help a user import their first session

Start from a working [local setup](agent-setup.md). The agent does the file preparation and verification; the user chooses the source, reviews what leaves their machine, and chooses where the result goes. Start with **one finished session**. One is enough to test retrieval; it won't produce cross-session links.

## Choose the source

Ask which harness produced the session. For OpenCode, follow the [local export preparation and manifest example](memory-pipeline.md#import-a-local-opencode-export), then continue at **Generate, inspect, then import** only after the user has reviewed the prepared text and approved the model calls. Do not run the Pi picker or apply Pi header checks to an OpenCode export.

## Guided terminal intake for Pi

Run `pnpm run weft intake "$TARGET"` from the Weft checkout (`fzf` required). Tab marks sessions; Enter continues to a local preparation menu. Choose **Prepare for local review**, then open a session to read the prepared JSON, including origin labels. Press `q` in the pager to return, or Esc in the review menu to finish. The printed private directory contains the transcripts and `manifest.json`; use that directory as `batch` below. To process the reviewed batch, select **Finish review and choose whether to process**, then **Approve and process this batch**. The confirmation shows a rough USD estimate with assumed rates and workload; it is not a spending cap. `pnpm run weft estimate "$batch"` shows the same estimate offline. Approval authorizes paid OpenAI calls, not database import. Esc exits without approving. Resume this review explicitly with `pnpm run weft intake --resume "$batch"`; it never resumes an old selection implicitly. Processing writes `run-01` and refuses to overwrite an existing run.

## Prepare a Pi session locally

Ask which project and session they want. If they don't know the path, offer the interactive `pnpm run sessions "$TARGET"` picker from the Weft checkout (`fzf` required). It lists sessions from the exact checkout, not every linked worktree. Sessions are grouped under their declared Pi parent; indentation shows the family, not proof of inherited evidence. A parent outside the list is marked. Tab marks one session, not its whole family. Filtering can hide its ancestors; clear the filter to see the full tree. Use only the path the user chose in this invocation; canceling the picker must not reuse an old `.local/selected-sessions.json`. Alternatively the user can give you one absolute Pi `.jsonl` path directly. Don't ask them to paste a transcript or key into chat.

With `WEFT_ROOT`, `TARGET`, and `SESSION_FILE` set to the three absolute paths, run this in one shell. It checks the source header, creates a fresh private batch, and prepares the manifest the importer expects. No model call or DB write occurs here.

```sh
set -eu
umask 077
cd "$WEFT_ROOT"
mkdir -p .local
batch=$(mktemp -d "$PWD/.local/first-import-XXXXXX")
node --input-type=module - "$TARGET" "$SESSION_FILE" "$batch" <<'JS'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const [target, source, batch] = process.argv.slice(2);
const project = realpathSync(target), path = realpathSync(source);
const header = JSON.parse(readFileSync(path, 'utf8').split('\n', 1)[0]);
if (header.type !== 'session' || header.cwd !== project || !/^[\w-]+$/.test(header.id ?? ''))
  throw Error('Expected a Pi session from this exact checkout; confirm the source with the user.');
const sessionId = header.id, transcript = `${sessionId}.transcript.json`;
const prepared = execFileSync(process.execPath, ['scripts/prepare-transcript.mjs', path], {maxBuffer: 64 * 1024 * 1024});
writeFileSync(join(batch, transcript), prepared, {flag: 'wx'});
writeFileSync(join(batch, 'manifest.json'), JSON.stringify({project, sessions: [{sessionId, path, transcript}]}, null, 2), {flag: 'wx'});
console.log({batch, sessionId, transcript, blocks: JSON.parse(prepared).length});
JS
```

Give the user the **actual local transcript path** to inspect. Pattern redaction doesn't guarantee the file is safe to send. Stop if the wrong branch, sensitive text, or unexpected material is present. Ask: **“May I send this reviewed transcript to OpenAI for Sol extraction and the resulting takeaways with their citations to Luna for classification, and send the takeaway texts to OpenAI for the required embeddings?”** Explain that this costs model usage and produces zero to three takeaways. Preparing or selecting a file is not upload approval.

## Generate, inspect, then import

Only after approval for this exact input, run from `WEFT_ROOT` with `batch` set to the printed path. Use an existing `OPENAI_API_KEY` in the environment or the user's Git-ignored Weft `.env`; don't print it. Choose a new run directory, never overwrite a partial run.

```sh
run="$batch/run-01"
node --env-file-if-exists=.env scripts/backfill-takeaways.mjs "$batch/manifest.json" "$run" --approve
```

Show where to inspect `$run/<sessionId>/classified.json` and `$run/relationships.json`. Check the actual count, scope, and evidence IDs; don't promise three takeaways. If there are none, say so. On this single-session import, an empty list of cross-session links is expected: takeaway texts are embedded, but there is no second session in the batch to compare. See [how similar takeaways become linked](memory-pipeline.md#how-similar-takeaways-become-linked) for the comparison and evidence check. Don't silently retry a paid call.

Confirm the destination: the initialized target repository's shared database, or a **new scratch database** for a trial. Stop any active writer first. For normal repo import, **omit the DB argument** so Weft uses the manifest project and its canonical Git identity:

```sh
(unset WEFT_DB_PATH WEFT_PROJECT; node scripts/import-session-graph.mjs "$run")
(cd "$TARGET" && unset WEFT_DB_PATH WEFT_PROJECT && node "$WEFT_ROOT/scripts/weft.mjs" inspect)
```

For a scratch trial instead, pass `"$batch/trial.lbdb"` as the importer's second argument and set `WEFT_DB_PATH="$batch/trial.lbdb"` when opening the inspector. Don't run both imports. For scratch queries in Pi, set `WEFT_DB_PATH` to the same file and `WEFT_PROJECT` to the manifest's `project`.

Verify **this session**, not just the database-wide count: open its ID in the inspector, compare the takeaways with `classified.json`, and follow one to its original cited entry ID and message. If there are zero takeaways, verify the session exists with none. Report the real DB path, imported count, and what you verified. Takeaway embeddings are included in the approved backfill. Live capture, semantic query mode, and benchmarks are not required.
