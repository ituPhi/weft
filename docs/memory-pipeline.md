# How a Pi session becomes a Weft memory

Weft lets a fresh Pi session answer “Where did we leave that work?” without asking the original agent to save a note. We build memory **after** the work, from sessions we explicitly select. Live message capture is optional; it does not start this pipeline.

## The writing path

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

A **consolidation** is one short passage about the session. Its writer receives the classified takeaways plus any supported outgoing links and their earlier takeaways. This lets a later passage explain what changed *without rewriting an earlier session with knowledge from the future*. With no links, the writer still produces a passage.

## Run the stages

These are individual scripts, not one automatic job. From the repo root, use Node 24+, `npm ci`, and `fzf` for the picker. Keep inputs and outputs under the Git-ignored `.local/` directory. **Selecting is not permission to upload:** review the prepared text and obtain approval before the model steps, which send data to OpenAI and require `OPENAI_API_KEY`.

1. **Select:** `npm run sessions -- /absolute/path/to/project` saves `.local/selected-sessions.json`.
2. **Prepare locally:** create a batch directory under `.local/` and copy the selection into `manifest.json` there. For each selected session run `node scripts/prepare-transcript.mjs "$session_file" > "$transcript"`. In the manifest retain `project`, `sessionId` and the original `path`, and add `transcript` to each session (path relative to the manifest). Use the session ID from the source header. Review before proceeding.
3. **Extract and classify** each approved transcript. In the commands below, `$run` is a new run directory directly under the batch directory; `$id` is the session ID, and `$transcript` is the path to its reviewed JSON.

   ```sh
   mkdir -p "$run/$id"
   node scripts/extract-takeaways.mjs "$transcript" > "$run/$id/takeaways.json"
   node scripts/classify-takeaways.mjs "$run/$id/takeaways.json" "$transcript" > "$run/$id/classified.json"
   ```

4. **Nominate, then judge.** The first decision model sees one later takeaway and earlier takeaway texts from this selection. A takeaway from another session qualifies only if its last cited message came before the later takeaway’s first cited message. The conversations can overlap; the cited messages cannot. It can nominate up to three, or none. `candidates.json` records the suggestions (including empty lists) by later takeaway ID; these are not graph links. The second decision model sees each nominated pair and its cited entries. It writes its checks and supported edges to `relationships.json`. Hand-labeled case arrays are still accepted in place of the shortlist for regression runs.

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
   npm run build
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

For a broad handoff, start with the passage. For a specific question, Pi can search takeaways directly. In either case, follow `CITES` and **read the entry text before citing it**. Two takeaways pointing to the same entry are one source, not two witnesses. An assistant saying “the worktree was clean” supports *the handoff reported a clean worktree*, not *the worktree is clean today*.

**What we observed:** in one fresh session with no Git access, Pi read the bundled [memory skill](../extensions/skills/weft-memory/SKILL.md), wrote its own read-only Cypher, found the worktree and last reported commit, and opened the cited entry before answering. That demonstrates the path works in one real case, not that recall is reliable across projects. See [Query memory from Pi](../README.md#query-memory-from-pi) to try it.
