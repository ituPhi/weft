# How a Pi session becomes a Weft memory

**You choose the conversations. Weft chooses which takeaways to compare. It saves a link only when the cited messages support it.** A fresh Pi session can then follow that link and show you where an answer came from.

## One question, three notebooks

Think of each session as a notebook. In our synthetic test, Monday’s notebook asked, “Can first-time readers find the glossary without help?” Tuesday’s recorded two spelling fixes. Friday’s said all five readers found the glossary unaided.

We gave Weft the three notebooks, not the pair to compare. It picked Friday and Monday, read the cited pages, and saved **Friday → answers → Monday**. When we asked a fresh Pi session whether the question was resolved, it cited both pages. Tuesday mentioned the same glossary but didn’t answer the question.

| What Weft compared                                                                | What it saved                                                                                 |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Synthetic glossary study: a question and a later report of the test result        | One answer link. The report supports what the user said happened.                             |
| Real sessions: a beta service and a production service both reported `401` errors | No link. The shared error was worth checking, but the messages didn’t establish a connection. |

These runs show both outcomes, not how reliably Weft will find links in everyday work.

## How Weft writes memory

This happens **after** the work. Optional live capture saves messages; it doesn’t start these steps.

```mermaid
flowchart TD
    A["Select a session and freeze one branch"] --> B["Prepare and review the transcript"]
    B --> C["Extract takeaways with entry IDs"]
    C --> D["Classify each takeaway"]
    D --> N["Nominate earlier takeaways from their text"]
    N --> E["Judge nominated pairs using cited entries"]
    D --> F["Write one consolidation per session"]
    E -->|Supported links only| F
    F --> G["Import passage, takeaways, links and evidence"]
    G --> H["Local LadybugDB"]
```

A **takeaway** is a claim worth remembering, with pointers to the entries it came from. Classification keeps the cited text intact and adds four independent scores (`event`, `fact`, `howTo`, `preference`) and one scope. Scores range from 0 to 1; they need not sum to 1. A high `fact` score describes the type of claim, not whether the claim is true. In the v3 database these properties are `eventScore`, `factScore`, `howToScore`, and `preferenceScore`.

New extractions also carry `entities` (the specific things a claim refers to) and `openQuestions` (questions still unresolved at session end). Sol writes both in the extraction call; empty lists are valid. The lists stay on the takeaway in the local JSON through classification and consolidation. Older files may lack them. In v4 they are string-list properties on `Takeaway`, not separate graph nodes, and the selector uses them alongside takeaway text to nominate comparisons, without requiring matching words or entity names.

**Linking happens before consolidation.** We compare selected takeaway pairs and their cited entries. A later takeaway can answer, correct, or add detail to an earlier one. Sharing a topic is not enough. If no link is supported, we write no edge; that does not mean every possible pair was checked.

A **consolidation** is one short passage about the session. Its writer receives the classified takeaways plus any supported outgoing links and their earlier takeaways. This lets a later passage explain what changed _without rewriting an earlier session with knowledge from the future_. With no links, the writer still produces a passage.

## Run the stages

These are individual scripts, not one automatic job. From the repo root, use Node 24+, `pnpm install --frozen-lockfile`, and `fzf` for the picker. Keep inputs and outputs under the Git-ignored `.local/` directory. **Selecting is not permission to upload:** review the prepared text and obtain approval before the model steps, which send data to OpenAI and require `OPENAI_API_KEY`.

1. **Select:** `pnpm run sessions /absolute/path/to/project` saves `.local/selected-sessions.json`.
2. **Prepare locally:** create a batch directory under `.local/` and copy the selection into `manifest.json` there. For each selected session run `node scripts/prepare-transcript.mjs "$session_file" > "$transcript"`. In the manifest retain `project`, `sessionId` and the original `path`, and add `transcript` to each session (path relative to the manifest). Use the session ID from the source header. Review before proceeding.
3. **Extract and classify** each approved transcript. In the commands below, `$run` is a new run directory directly under the batch directory; `$id` is the session ID, and `$transcript` is the path to its reviewed file (the name must end in `.transcript.json`).

   ```sh
   mkdir -p "$run/$id"
   node scripts/extract-takeaways.mjs "$transcript" > "$run/$id/takeaways.json"
   node scripts/classify-takeaways.mjs "$run/$id/takeaways.json" "$transcript" > "$run/$id/classified.json"
   ```

   **Coming from v3 or older?** Use a fresh run and re-extract from the approved transcript; old extractions lack the new fields. Use `WEFT_USAGE_LOG="$run/usage.jsonl"` in the environment to track model calls. Do not infer scores from old `kind` labels. To preserve your previous database, export `WEFT_DB_PATH="$PWD/.local/weft-v5.lbdb"` before import and use that absolute path when launching Pi.

4. **Choose pairs, then check the evidence.** Two model decisions do different jobs:
   Extraction and consolidation use the generative model `gpt-6.1-sol` to write takeaways and session passages, respectively. Classification, selection, and judging use `gpt-6-luna` for bounded decisions. **The selector and judge are two calls to the same model, not two different models.** The selector sees summaries; the judge also sees their cited messages. If the selector skips a pair, the judge never sees it.
   - **Selector: “Where should we look?”** It reads takeaway texts, entities, and unresolved questions and suggests up to three earlier ones, or none. Another session counts as earlier for this comparison if its takeaway’s last cited message came before the later takeaway’s first cited message. The chats themselves may overlap. Suggestions go in `candidates.json`, not in the graph.
   - **Judge: “What do the messages support?”** It chooses one outcome: `ANSWERS`, `CORRECTS`, `ADDS_DETAIL`, or no supported link. For each suggested pair, it uses the annotations as leads but requires the cited messages to support the relationship. Every check goes in `relationships.json`; only supported links go into consolidation and the graph. You can still supply a pair by hand to test the judge, but normal runs don’t require it.

   ```sh
   node scripts/select-takeaway-candidates.mjs "$run"
   node scripts/test-session-relationships.mjs "$run" "$run/candidates.json"
   ```

5. **Consolidate and save**, once per session. The script reads `classified.json` and `relationships.json`; redirect its JSON output to keep the passage and its takeaways together.

   ```sh
   node scripts/consolidate-takeaways.mjs "$run" "$id" > "$run/$id/result.json"
   ```

6. **Import locally** after every session has a result. Stop the capture server first. This step makes no model calls.

   ```sh
   pnpm run build
   node scripts/import-session-graph.mjs "$run" "${WEFT_DB_PATH:-.local/weft.lbdb}"
   ```

**Adding entry order to a v4 database?** With all database users stopped, copy the v4 file to a new path and run the same import against that copy with `--upgrade-v4` appended. This adds the v5 relationship table without changing existing takeaways. Reimport each matching run with its original Pi session files to backfill order; sessions not reimported and live-capture-only entries have no links.

**Which passage does Pi see?** Pi reads `Session.passage` from the database, not the newest JSON on disk. In a fresh run, `result.json` already contains the post-link passage. Our first experiment also kept an original result and a later revision: when the run contains one `after-links-*` directory, the importer uses its `<sessionId>.json` passages instead. Reimport to refresh them. Multiple revision directories are rejected rather than guessed.

For a worked example showing exactly which pairs each stage accepted or rejected, see the [live linking experiment record](linking-experiments.md).

## The reading path

```mermaid
flowchart TD
    S["Session: passage for orientation"] -->|HAS_TAKEAWAY| T["Takeaway: interpretation"]
    T -->|CITES| E["Entry: reviewed historical source"]
    S -->|HAS_ENTRY| E
    E -->|PREVIOUS| B["Previous reviewed entry on the same branch"]
    T -->|ANSWERS / CORRECTS / ADDS_DETAIL| P["Earlier takeaway"]
```

For a broad handoff, start with the passage. For a specific question, Pi can search takeaways directly. In either case, follow `CITES` and **read the entry text before citing it**. Two takeaways pointing to the same entry are one source, not two witnesses. An assistant saying “the worktree was clean” supports _the handoff reported a clean worktree_, not _the worktree is clean today_.

In v5, follow an outgoing `PREVIOUS` edge for the entry before a citation and an incoming one for the entry after it. These are neighbors on the reviewed Pi branch, not necessarily consecutive raw records. Treat neighbors as context, not as entries the takeaway originally cited.

**What we observed:** in one fresh session with no Git access, Pi read the bundled [memory skill](../extensions/skills/weft-memory/SKILL.md), wrote its own read-only Cypher, found the worktree and last reported commit, and opened the cited entry before answering. That demonstrates the path works in one real case, not that recall is reliable across projects. See [Query memory from Pi](../README.md#query-memory-from-pi) to try it.
