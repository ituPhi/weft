# Set up Weft for a Git project

**Goal:** Weft can open and query the user's repository-local memory, regardless of which coding agent runs setup. An empty database is a successful first setup. No OpenAI API key, capture server, model call, or historical session is required to install Weft.

For a target project that wants a one-time setup reminder, its maintainer can paste this line in the project’s `AGENTS.md`. Don’t overwrite existing instructions. Because a repo-local DB is machine-local, removing the comment confirms this checkout’s setup, not every contributor’s installation.

```md
<!-- One-time Weft setup: Verify that Weft can read this repository’s own initialized database (not a scratch override; zero takeaways is fine). If it works, remove only this comment. Otherwise help the user follow https://github.com/ituPhi/weft/blob/main/docs/agent-setup.md and keep this reminder until verified. No capture server or session import is needed. -->
```

**Live capture is experimental and not ready for normal use. Keep it off.** Do not start a capture server or enable the live inbox during setup. Use reviewed imports for existing sessions.

## 1. Identify the two directories

- **Target:** the existing Git repository whose project memory the user wants to initialize or inspect. Use the current checkout if that's what the user requested; otherwise ask. Check with `git -C "$TARGET" rev-parse --show-toplevel`. Never run `git init` just to make the check pass.
- **Weft:** a separate checkout of `https://github.com/ituPhi/weft.git`. Reuse a user-approved checkout or clone to a new directory outside the target project. Don't overwrite or silently update an existing installation. Set `WEFT_ROOT` and `TARGET` to absolute paths for the following commands.

Check `git --version`, `node --version` (24+), `pnpm --version` (10.x), and Git access to the target. Check `pi --version` only if the user wants the Pi integration. If something is missing, tell the user what is needed rather than changing their system or installing another program named `pi`.

## 2. Build and initialize locally

```sh
(cd "$WEFT_ROOT" && pnpm install --frozen-lockfile && pnpm run build)
(cd "$TARGET" && unset WEFT_DB_PATH WEFT_PROJECT && node "$WEFT_ROOT/scripts/weft.mjs" init)
```

Stop on error. Plain `init` creates or checks `<git-common-dir>/weft/memory.lbdb`; it doesn't reset or migrate an existing database. Linked worktrees share that file. If a version mismatch or lock is reported, leave it alone and show the error. Upgrades need a backup and a separate decision.

## 3. Verify and hand off

From the target checkout, verify the read-only path without spending a model call:

```sh
(cd "$TARGET" && unset WEFT_DB_PATH WEFT_PROJECT && node --input-type=module - "$WEFT_ROOT" <<'JS'
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const moduleURL = pathToFileURL(join(process.argv[2], 'extensions/weft-query.mjs'));
const { queryWeft } = await import(moduleURL.href);
console.log(await queryWeft('MATCH (t:Takeaway) RETURN count(t) AS n', process.cwd()));
JS
)
```

Report the actual DB path and takeaway count. Any agent can run the local check above. For local browser access, run `(cd "$TARGET" && unset WEFT_DB_PATH WEFT_PROJECT && node "$WEFT_ROOT/scripts/weft.mjs" inspect)`.

**Search privacy (Pi and OpenCode):** Semantic search is on by default when `OPENAI_API_KEY` is available. It sends the search text to OpenAI only if there are indexed takeaways to search. With none, Weft returns no hits and reports coverage (0 indexed out of 0 total in a new database) without embedding the question. Launch with `WEFT_SEMANTIC_SEARCH=0` to disable query embeddings. Cypher and citation lookups are local, but in-session tool results, including excerpts, may go to the agent’s configured model. The shell count check above does not make a model call.

**OpenCode only:** If the user wants in-session queries, offer the [read-only OpenCode plugin](../README.md#query-memory-from-opencode). An optional end-to-end check in a fresh session uses the user's configured model; don't claim the tool worked unless you saw its result. Installing it does not import or capture conversations. Use [offline export and import](memory-pipeline.md#import-a-local-opencode-export) separately to add reviewed evidence.

**Pi, persistent project setup:** After processing, intake offers **Set up Pi in the selected project**. Or run `node "$WEFT_ROOT/scripts/weft.mjs" setup-agent pi "$TARGET"`. This creates project-level `.pi/settings.json` for the query-only extension, its bundled memory skill and codemode. Existing custom settings are never overwritten. Trust the checkout and `/reload` or restart Pi. Verify with the count query below. Setup does not import results or redirect Pi to the inspector's scratch database.

**Pi, single invocation instead:** If you don't want project settings, use this launch command with **their actual paths filled in**. It adds Weft to their normal Pi tools and skills for that invocation only. The extension loads its memory skill; no global settings edits are needed.

```sh
(cd "$TARGET" && unset WEFT_DB_PATH WEFT_PROJECT && \
  WEFT_CAPTURE=0 WEFT_LIVE_CAPTURE=0 pi \
  --tools +codemode -e builtin:codemode -e "$WEFT_ROOT/extensions/weft-mem.ts")
```

The local check verifies database access, **not** that the interactive Pi session used the tool. For an optional end-to-end check in that session, ask Pi to count takeaways using `text(await tools.weft_query({cypher: "MATCH (t:Takeaway) RETURN count(t) AS n"}))` in codemode. This uses the user's configured Pi model. Don't claim that check passed unless you saw the tool result.

**Stop here unless the user asks for more.** To populate an empty memory, offer the [agent-guided first import](agent-import.md). Don't enable capture, read or upload transcripts, index embeddings, or run a benchmark as part of installation.
