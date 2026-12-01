## Working Style

Teach user as your work.
Code understanding for the user is key
Code must be human readable

## Project overview

Weft is a standalone experiment in local memory for existing agent harnesses, starting with Pi. The goal is to let agents save useful context across sessions and retrieve it later without losing track of where it came from.

The optional capture server stores user and assistant text via `POST /messages`. Separately, scripts turn selected sessions into takeaways, check possible links against the cited messages, and write a short passage per session. Pi uses the `weft_query` tool to read the imported graph. Start with [the pipeline guide](docs/memory-pipeline.md) for examples and commands.

## Build and check

Use Node 24 or newer. Install dependencies with `pnpm install --frozen-lockfile`, build with `pnpm run build`, and run static checks with `pnpm run check`.

## Test Weft in Pi

After building Weft, run `node "$HOME/Documents/dev/weft/scripts/weft.mjs" init` once from the target repository. Linked worktrees share its Git-local database. Run this from the project you want to test (for example, `ketzai-agent`). Pi keeps that project's context files, loads only the Weft skill, and exposes `weft_query` through codemode. Capture is disabled.

```sh
WEFT_CAPTURE=0 pi \
  --no-extensions --no-mcp \
  --tools codemode,weft_query \
  --no-skills --skill "$HOME/Documents/dev/weft/extensions/skills/weft-memory/SKILL.md" \
  --no-prompt-templates \
  -e builtin:codemode \
  -e "$HOME/Documents/dev/weft/extensions/weft-mem.ts"
```

## Vector search setup

Install the official vector extension using the `lbug` CLI that matches the project's LadybugDB version. This checks local tooling without opening the Weft database:

```sh
printf 'INSTALL vector;\nLOAD EXTENSION vector;\n' | lbug :memory:
```

Semantic search uses exact cosine ranking (introduced in v7, retained in v8); it does not require the vector extension. Index only approved takeaway IDs using OpenAI's `text-embedding-3-small` (1,536 dimensions). `WEFT_SEMANTIC_SEARCH=1` enables question embedding in the existing `weft_query` tool. Keep `OPENAI_API_KEY` in the environment or Git-ignored `.env`. See the README for setup.

## Keep session data private

Keep transcripts and run outputs in Git-ignored `.local/`. Repo databases live under `<git-common-dir>/weft/`; scratch databases can still live under `.local/`. Selecting a session is not permission to upload it: review the prepared text and obtain approval before calling external models.
