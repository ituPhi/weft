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

A **takeaway** is a claim worth remembering, with pointers to the entries it came from. Classification adds two hints: what kind of memory it is (for example, an event or a procedure) and where it applies (for example, this project). Neither label verifies the claim.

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

4. **Choose pairs, then check the evidence.** Two model decisions do different jobs:
   - **Selector: “Where should we look?”** It reads takeaway texts and suggests up to three earlier ones, or none. Another session counts as earlier for this comparison if its takeaway’s last cited message came before the later takeaway’s first cited message. The chats themselves may overlap. Suggestions go in `candidates.json`, not in the graph.
   - **Judge: “What do the messages support?”** For each suggested pair, it reads both claims and their cited messages. Every check goes in `relationships.json`; only supported links go into consolidation and the graph. You can still supply a pair by hand to test the judge, but normal runs don’t require it.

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
   node scripts/import-session-graph.mjs "$run" .local/weft.lbdb
   ```

**Which passage does Pi see?** Pi reads `Session.passage` from the database, not the newest JSON on disk. In a fresh run, `result.json` already contains the post-link passage. Our first experiment also kept an original result and a later revision: when the run contains one `after-links-*` directory, the importer uses its `<sessionId>.json` passages instead. Reimport to refresh them. Multiple revision directories are rejected rather than guessed.

## The reading path

```mermaid
flowchart TD
    S["Session: passage for orientation"] -->|HAS_TAKEAWAY| T["Takeaway: interpretation"]
    T -->|CITES| E["Entry: reviewed historical source"]
    S -->|HAS_ENTRY| E
    T -->|ANSWERS / CORRECTS / ADDS_DETAIL| P["Earlier takeaway"]
```

For a broad handoff, start with the passage. For a specific question, Pi can search takeaways directly. In either case, follow `CITES` and **read the entry text before citing it**. Two takeaways pointing to the same entry are one source, not two witnesses. An assistant saying “the worktree was clean” supports _the handoff reported a clean worktree_, not _the worktree is clean today_.

**What we observed:** in one fresh session with no Git access, Pi read the bundled [memory skill](../extensions/skills/weft-memory/SKILL.md), wrote its own read-only Cypher, found the worktree and last reported commit, and opened the cited entry before answering. That demonstrates the path works in one real case, not that recall is reliable across projects. See [Query memory from Pi](../README.md#query-memory-from-pi) to try it.
