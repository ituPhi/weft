# How a reviewed session becomes a Weft memory

**You choose the conversations. Weft shortlists cross-session takeaway pairs, then judges them. It saves a takeaway relationship only when the judge finds support in the cited messages.** You can follow a takeaway’s citations even when it has no relationship to another takeaway.

## One question, three notebooks

Think of each session as a notebook. In our synthetic test, Monday’s notebook asked, “Can first-time readers find the glossary without help?” Tuesday’s recorded two spelling fixes. Friday’s said all five readers found the glossary unaided.

We gave Weft the three notebooks, not the pair to compare. It picked Friday and Monday, read the cited pages, and saved **Friday → answers → Monday**. When we asked a fresh Pi session whether the question was resolved, it cited both pages. Tuesday mentioned the same glossary but didn’t answer the question.

| What Weft compared                                                                | What it saved                                                                                 |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Synthetic glossary study: a question and a later report of the test result        | One answer link. The report supports what the user said happened.                             |
| Real sessions: a beta service and a production service both reported `401` errors | No link. The shared error was worth checking, but the messages didn’t establish a connection. |

These runs show both outcomes, not how reliably Weft will find links in everyday work.

## How Weft writes memory

This happens **after** the work. Live capture is experimental and not ready for normal use. Leave it off; historical import needs no capture server.

```mermaid
flowchart TD
    A["Select a session and freeze one branch"] --> B["Prepare and review the transcript"]
    B --> C["Extract takeaways with entry IDs"]
    C --> D["Classify each takeaway"]
    D --> V["Embed exact takeaway text"]
    V --> N["Shortlist cross-session pairs by cosine (local)"]
    N --> E["Judge claims against cited evidence (Luna)"]
    E --> G["Review and import takeaways, citations and supported links (local)"]
    E -. optional separate step .-> F["Write a session passage"]
    F --> G
    G --> H["Local LadybugDB"]
```

A **takeaway** is a claim worth remembering, with pointers to the entries it came from. Classification keeps the cited text intact and adds four independent scores (`event`, `fact`, `howTo`, `preference`) and one scope. Scores range from 0 to 1; they need not sum to 1. A high `fact` score describes the type of claim, not whether the claim is true. In the v3 database these properties are `eventScore`, `factScore`, `howToScore`, and `preferenceScore`.

New extractions also carry `entities` (the specific things a claim refers to) and `openQuestions` (questions still unresolved at session end). Sol writes both in the extraction call; empty lists are valid. The lists stay on the takeaway in the local JSON through classification and consolidation. Older files may lack them. In v4 they are string-list properties on `Takeaway`, not separate graph nodes, and the judge reads them as context, not proof. They do not filter the comparison pool.

### How similar takeaways become linked

**Similarity decides what to compare; the cited evidence decides what to link.** An embedding represents the meaning of a takeaway’s text as a vector (a list of numbers). Weft compares vectors **locally**, using cosine similarity to decide which pairs to put on the judge’s desk. Luna reads the two claims and the entries they cite, not their cosine scores. A shared topic earns a look, not an edge. Import is a separate local command: it saves the takeaways and citations, plus only the supported links. No link does not prove that no relationship exists.

| Comparison                                                   | What it looks at                                                                                          | What comes out                                                                     |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Within one batch                                             | Up to three closest matches per takeaway from other sessions in the batch; dates do not filter candidates | Each unique pair goes to Luna; direction comes from evidence, not nomination order |
| [Against an earlier import](#link-against-an-earlier-import) | Up to three matches per new takeaway from imported sessions, with strictly separated citation windows     | A separate packet to review before Luna sees the older evidence                    |
| Question search                                              | The question’s vector versus stored takeaway vectors in the selected project                              | Read-only ranked starting points; no relationship judging or graph writes          |

**Sol-first backfill does not require consolidation.** If you choose to write session passages separately, judge the links first.

An optional **consolidation** is one short passage about the session. For automatically nominated pairs, its writer receives the classified takeaways plus supported outgoing links to strictly earlier cited evidence. Explicit diagnostic cases supply their own ordering; verify that order before using them in a historical passage. This lets a later passage explain what changed _without rewriting an earlier session with knowledge from the future_. With no links, the writer still produces a passage.

For the separate **turn-by-turn candidate experiment**, see [Does the turn contain a memory?](memory-decisions.md). It replays reviewed evidence without importing or changing this graph.

### Forked conversations in prepared transcripts

For Pi, each block keeps its entry ID and an `origin`: `inherited` for an identical entry in the verified shared prefix, `new` for material outside the declared parent history (or a session with no declared parent), and `unknown` when that history cannot be verified. The check uses the direct parent in the same session directory and checkout, not text similarity, role filenames, or worktree names. Older prepared files remain unchanged; prepare a fresh review copy to see the labels. No parent-only messages are added. These labels do not merge graph nodes or prove a claim is independently verified.

## Import a local OpenCode export

Export and preparation are local: Weft calls the installed `opencode` CLI; it does not read the OpenCode database directly or capture sessions as they happen. Approved model processing is separate. To read the resulting memory in a session, use the separate [read-only OpenCode plugin](../README.md#query-memory-from-opencode).

### Export multiple sessions at once

From the Weft checkout, preview the most recent 25 listed sessions from the exact checkout you want to import, then export them into batches of 10:

```sh
project=/absolute/path/to/project-checkout
out="$PWD/.local/opencode-review"
node scripts/export-opencode-batches.mjs "$project" "$out" --limit 25 --batch-size 10 --dry-run
node scripts/export-opencode-batches.mjs "$project" "$out" --limit 25 --batch-size 10
```

`--dry-run` lists IDs without exporting or creating files. Omit `--limit` to select all root sessions reported by `opencode session list` for that exact checkout. Child sessions are not listed; use an explicit export below if needed. The default batch size is 10. The output directory must be new: the script will not overwrite existing reviews.

Each `batch-001/`, `batch-002/`, etc. contains private raw exports, prepared `*.transcript.json` review copies and one `manifest.json`. Empty sessions are skipped. If an export fails, the script stops without publishing that batch; completed batches remain usable. No model is called and nothing is imported. Review each transcript, remove unwanted sessions from its manifest, then follow [Sol-first backfill](#sol-first-backfill-no-live-capture) with `batch="$out/batch-001"` (repeat per approved batch). Within a batch, each takeaway can nominate its three closest cross-session neighbors regardless of time. To discover candidates from earlier imports too, see **Link against an earlier import** below.

### Export one known session manually

From the Weft checkout, set `umask 077` before creating the private batch directory or redirecting output. Substitute the native session ID for `ses_example`:

```sh
umask 077
batch="$PWD/.local/opencode-batch"
mkdir -p "$batch"
opencode export ses_example > "$batch/session.export.json"
node scripts/prepare-transcript.mjs --format opencode-export-v1 "$batch/session.export.json" > "$batch/session.transcript.json"
```

Use the normal export, not `--sanitize`: sanitized exports are not usable as Weft source files. Treat the raw export as sensitive. Preparation runs locally and produces a review copy, not a guarantee that secrets are gone. Inspect the entire prepared file, delete blocks you don’t want to share, and keep only verbatim excerpts of retained `text`. To hide material inside an excerpt, replace each omitted span with `[redacted]`; do not paraphrase. Keep the remaining entry IDs and their order unchanged. Keep exports, reviewed transcripts, manifests, and run outputs private under Git-ignored `.local/`; `umask` restricts newly created files and does not fix permissions on existing ones. Only approve model processing once the reviewed text is safe to send to the selected provider.

Create `manifest.json` in the batch directory:

```json
{
  "project": "/absolute/path/to/project-checkout",
  "sessions": [
    {
      "format": "opencode-export-v1",
      "sessionId": "opencode-ses_example",
      "path": "/absolute/path/to/weft/.local/opencode-batch/session.export.json",
      "transcript": "session.transcript.json"
    }
  ]
}
```

Set `sessionId` to `opencode-` followed by the native `ses_…` ID. `path` is the absolute path to the raw export; `transcript` is the manifest-relative path to the reviewed `.transcript.json` file. Optional `through` is the ID of the last retained entry to include, not a session or message ID; omit it to use the last reviewed entry.

Preparation honors the export’s revert marker: it excludes the reverted message (or part, for a part-level revert) and everything after it. OpenCode fork origins are `unknown`; Weft does not verify a shared prefix for these exports.

A manifest can mix reviewed Pi sessions and OpenCode exports as long as every source is from the **same exact checkout** as `project`, not just the same repository or a linked worktree. Keep the usual Pi manifest entries and add the OpenCode entries explicitly. After review, use the same backfill or manual stages and the same local graph importer as for Pi. To add another source, see the [reviewed session source protocol](session-source-protocol.md).

## Sol-first backfill (no live capture)

Select finished sessions from the same exact checkout and review each prepared transcript before approving Sol/Luna processing and embedding of resulting takeaway texts. For Pi, complete steps 1 and 2 under [Run the stages](#run-the-stages); for OpenCode, follow [Import a local OpenCode export](#import-a-local-opencode-export). The wrapper validates every session before any model call, saves a private `approved.transcript.json` per session, and pins the approved evidence in `review-lock.json`. Keep the run and batch together: import verifies the lock, rejecting changed reviews or retained source evidence. Appending later Pi entries beyond the reviewed leaf does not change the pin. The graph stores reviewed evidence entries, not full source transcripts. Use the command below instead of manually running steps 3–6. Set `batch` to the directory containing the reviewed manifest and `db` to the explicit experiment database. After building Weft, check the profile with `pnpm run weft config show`, then run only after approval:

```sh
# For Ollama approval, refuse to process with any hosted profile:
pnpm run weft process "$batch" --approve --local-only
# Only for explicitly approved hosted processing, omit --local-only.
run="$batch/run-01"
```

Inspect `$run/<sessionId>/takeaways.json` (Sol’s claims), `classified.json` (Luna’s classification and scope), and `$run/relationships.json` (`nominations` for shortlisted pairs and their cosine scores, `checks` for judgments, `edges` for supported links). `result.json` contains the classified takeaways without a passage. The sibling `embeddings.json` holds the required vectors, embedding model metadata, and text hashes. Empty sessions need no vectors. The local importer checks vector count, embedding compatibility, finite nonzero vectors, and a SHA-256 hash of the exact takeaway text. A missing or invalid record rejects the batch; it never imports a takeaway first and schedules its vector for later. To import that run locally, execute `node scripts/import-session-graph.mjs "$run" "$db"`.

Sol reads the reviewed session **without Luna message annotations** and writes zero to three cited takeaways. Luna labels those takeaways. Weft embeds the exact takeaway texts, nominates pairs locally, then Luna evaluates them using the claims and their original cited evidence. This path doesn't spend another Sol call writing a passage. Embedding the takeaway text with the selected model is part of this approved pipeline even when semantic query mode is off. It doesn't merge nodes, promote live drafts, or touch the repo database unless explicitly imported there.

The default is the existing hosted path. See [configure Ollama](agent-setup.md#optional-configure-ollama-for-weft) to opt into local processing and embeddings. Config inspection is offline and does not check the daemon or download models. Local processing has no USD estimate. Use a separate database if the embedding space changes; Weft does not mix incompatible vectors.

For each pair, the question is: **What relationship do the citations support, if any, and in which direction?** Input order does not imply chronology. A restatement of the same claim with no substantive addition is `REPEATS`; a distinct occurrence is not automatically a repeat. A proposal to change a policy does not supersede it. Luna judges the relationship and its orientation separately. For directional kinds, an undetermined direction means no edge. `REPEATS` and `CONFLICTS_WITH` are symmetric; their stored arrows need not indicate chronology. A single session has no within-batch pairs, but can still link against earlier imports.

```cypher
MATCH (a:Takeaway)-[r:REPEATS]->(b:Takeaway)
RETURN a.text, b.text, r.probabilities
```

Hosted judging preserves the model’s option probabilities as JSON on supported links. Links without distributions keep null. Ollama uses categorical labels and verdicts rather than hosted probability scores; neither labels nor scores establish that a claim is true. Follow the cited evidence. Use a fresh database for independent judging experiments.

### Where the core pipeline lives

`lib/pipeline/process-batch.mjs` is the entry point for processing one approved manifest. It validates and pins the reviewed inputs, extracts all sessions, then classifies and embeds each session and judges nominated pairs. Stages pass values directly; the files are a private record for review and import, not stdout exchanged between processes. The commands in `scripts/` remain available for both complete runs and individual stages. The importer is deliberately separate: approving external processing does **not** approve writing to the database.

### Link against an earlier import

The lower-level backfill command also accepts `--approve --local-only` when a local run needs a custom output directory. Incremental linking is hosted-only. To use it, add `--link-against "$db"` to `node --env-file-if-exists=.env scripts/backfill-takeaways.mjs "$batch/manifest.json" "$run" --approve` with a new run directory. Weft reads that existing database locally. Weft recognizes the default repository database even when you pass its path explicitly. Import and incremental linking use the repository's shared identity in either case. Separate scratch databases still use the manifest checkout as their project key.

Weft locally shortlists up to three already imported takeaways per new takeaway, excluding sessions in the current batch and pairs whose citation windows overlap or touch. Incremental links are evaluated in later-to-earlier order by cited time; a newly imported session can be the earlier endpoint. Check `cross-link-candidates.json`. If it contains candidates, review the exact claims and cited evidence before running `node --env-file-if-exists=.env scripts/judge-cross-links.mjs "$run" --approve`. Review `cross-links.json` before importing into the same database. If the candidate list is empty, backfill already writes an empty verdict file: skip the judging command and import directly. Import rechecks the claims, citations and chronology; `no_supported_link` writes no edge. After reviewing the run, choose **one** import command from the Weft checkout:

```sh
# Initialized repository memory: the manifest identifies the repository.
(unset WEFT_DB_PATH WEFT_PROJECT; node scripts/import-session-graph.mjs "$run")

# OR a scratch database originally imported by explicit path:
node scripts/import-session-graph.mjs "$run" "$db"
```

## Run the stages

These individual model scripts are hosted-only. They use the active OpenAI profile: `inference.extractModel` for extraction and consolidation, and `inference.decisionModel` for classification and relationship judgments. Check the selected models with `weft config show`. For Ollama, use the reviewed processing command above; selection and preparation below are local in either mode. From the repo root, use Node 24+, `pnpm install --frozen-lockfile`, and `fzf` for the picker. Keep inputs and outputs under the Git-ignored `.local/` directory. **Selecting is not permission to upload:** review the prepared text and obtain approval before the model steps, which send data to OpenAI and require `OPENAI_API_KEY`.

1. **Select:** `pnpm run sessions /absolute/path/to/project` saves `.local/selected-sessions.json` when you accept a selection. Escape or no match leaves any existing file untouched; check that this invocation saved a new selection before copying it.
2. **Prepare locally:** create a batch directory under `.local/` and copy the selection into `manifest.json` there. For each selected session run `node scripts/prepare-transcript.mjs "$session_file" > "$transcript"`. In the manifest retain `project`, `sessionId` and the original `path`, and add `transcript` to each session (path relative to the manifest). Use the session ID from the source header. Review before proceeding.
3. **Extract and classify** each approved transcript. In the commands below, `$run` is a new run directory directly under the batch directory; `$id` is the session ID, and `$transcript` is the path to its reviewed file (the name must end in `.transcript.json`).

   ```sh
   mkdir -p "$run/$id"
   node scripts/extract-takeaways.mjs "$transcript" > "$run/$id/takeaways.json"
   node scripts/classify-takeaways.mjs "$run/$id/takeaways.json" "$transcript" > "$run/$id/classified.json"
   ```

   **Coming from v3 or older?** Use a fresh run and re-extract from the approved transcript; old extractions lack the new fields. Use `WEFT_USAGE_LOG="$run/usage.jsonl"` in the environment to track model calls. Do not infer scores from old `kind` labels. To preserve your previous database, export `WEFT_DB_PATH="$PWD/.local/backfill-experiment.lbdb"` before import and use that same database path when inspecting the results.

4. **Review and embed the classified texts.** Check the `takeaways[].text` in every manifest session’s `classified.json`. Only after authorizing those exact texts for upload to OpenAI, run:

   ```sh
   pnpm run build
   node --env-file-if-exists=.env scripts/embed-run-takeaways.mjs "$run" --classified --approve
   ```

   This sends only the takeaway texts, before any `result.json` exists. For an older completed run that only needs vectors for import, review the texts in `result.json` and omit `--classified`. The Sol-first wrapper already writes vectors. If embedding fails, resolve the issue before judging or importing; do not use a subset.

5. **Nominate and judge cross-session pairs.** In both this path and Sol-first backfill, rank all other-session takeaways by cosine and nominate up to three per takeaway, breaking ties by takeaway reference. Mutual nominations produce just one Luna call. Dates, including overlapping citation windows, do not affect ranking. Scores are recorded locally and are not sent to the judge. Luna can find no supported link; directed relationships such as a correction require the evidence to establish which claim corrects which.

   Luna reads both claims, annotations, and cited turns, then chooses `ANSWERS`, `CORRECTS`, `ADDS_DETAIL`, `SUPERSEDES`, `CONFLICTS_WITH`, `REPEATS`, or no supported link. `relationships.json` records the nominations and verdicts separately. Only supported links go into consolidation and the graph. Automatic mode requires matching embedding artifacts for every nonempty session; there is no fallback. An optional second argument supplies explicit diagnostic cases: this judges just those pairs without embeddings or automatic nomination.

   ```sh
   node scripts/test-session-relationships.mjs "$run"
   ```

6. **Consolidate and save**, once per nonempty session. For a session with no takeaways, copy its `classified.json` to `result.json` instead. The script reads `classified.json` and `relationships.json`; redirect its JSON output to keep the passage and its takeaways together.

   ```sh
   node scripts/consolidate-takeaways.mjs "$run" "$id" > "$run/$id/result.json"
   ```

7. **Import locally** after every session has a result and every takeaway has its matching embedding. Stop other writers first, including any capture server. This step makes no model calls.

   ```sh
   node scripts/import-session-graph.mjs "$run" # initialized Git repository of manifest.project
   ```

**Migrating an older database?** Plain `init` does not upgrade it. Stop database users, make a backup, then run `node /absolute/path/to/weft/scripts/weft.mjs init --upgrade-v9` from the owning repository for a v9 → v10 upgrade. Use the matching `--upgrade-v7` or `--upgrade-v8` for those versions. An upgrade does not rerun the judge or re-embed takeaways. Verify known citations afterward. To populate missing `PREVIOUS` edges, reimport matching reviewed runs with their retained source files; migration alone cannot reconstruct entry order.

**Which passage is stored?** Read `Session.passage` from the database, not the newest JSON on disk. In a manually consolidated run, `result.json` contains the post-link passage. In a Sol-first run without consolidation, `Session.passage` is empty. Our first experiment also kept an original result and a later revision: when the run contains one `after-links-*` directory, the importer uses its `<sessionId>.json` passages instead. Reimport to refresh them. Multiple revision directories are rejected rather than guessed.

For a worked example showing exactly which pairs each stage accepted or rejected, see the [live linking experiment record](linking-experiments.md).

For a measured comparison of fresh Pi sessions answering the same historical question with and without Weft, see the [first retrieval benchmark](retrieval-benchmarks.md).

## The reading path

```mermaid
flowchart TD
    S["Session: passage for orientation"] -->|HAS_TAKEAWAY| T["Takeaway: interpretation"]
    T -->|CITES| E["Entry: reviewed historical source"]
    S -->|HAS_ENTRY| E
    E -->|PREVIOUS| B["Previous reviewed entry on the same branch"]
    T -->|ANSWERS / CORRECTS / ADDS_DETAIL / SUPERSEDES / CONFLICTS_WITH / REPEATS| P["Related takeaway in another session"]
```

For a broad handoff, start with the passage if present; otherwise inspect the session’s takeaways. For a specific question, search the takeaways directly. If semantic search is available, it embeds the question with the selected embedding model and ranks compatible stored project takeaways locally; it neither calls the link judge nor changes the graph. In either case, follow `CITES` and **read the entry text before citing it**. Two takeaways pointing to the same entry are one source, not two witnesses. An assistant saying “the worktree was clean” supports _the handoff reported a clean worktree_, not _the worktree is clean today_.

Follow an outgoing `PREVIOUS` edge for the entry before a citation and an incoming one for the entry after it. These are neighbors on the reviewed timeline, not necessarily consecutive raw records. Treat neighbors as context, not as entries the takeaway originally cited.

**What we observed:** in one fresh session with no Git access, Pi read the bundled [memory skill](../extensions/skills/weft-memory/SKILL.md), wrote its own read-only Cypher, found the worktree and last reported commit, and opened the cited entry before answering. That demonstrates the path works in one real case, not that recall is reliable across projects. See [Query memory from Pi](../README.md#query-memory-from-pi) to try it.
