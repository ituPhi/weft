## Working Style

Teach user as your work.
Code understanding for the user is key
Code must be human readable

## Project overview

Weft is a standalone experiment in local memory for existing agent harnesses, starting with Pi. The goal is to let agents save useful context across sessions and retrieve it later without losing track of where it came from.

The optional capture server stores user and assistant text via `POST /messages`. Separately, scripts turn selected sessions into takeaways, check possible links against the cited messages, and write a short passage per session. Pi uses the `weft_query` tool to read the imported graph. Start with [the pipeline guide](docs/memory-pipeline.md) for examples and commands.

## Build and check

Use Node 24 or newer. Install dependencies with `pnpm install --frozen-lockfile`, build with `pnpm run build`, and run static checks with `pnpm run check`.

## Keep session data private

Keep transcripts, run outputs, and the development database under `.local/`, outside Git. Selecting a session is not permission to upload it: review the prepared text and obtain approval before calling external models.
