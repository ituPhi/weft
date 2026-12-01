// Print a local review copy. This script never calls a model.
import { readSession } from "../lib/session-source.mjs";

const args = process.argv.slice(2);
const format = args[0] === "--format" ? args.splice(0, 2)[1] : "pi-jsonl-v1";
const [path] = args;
if (!path || path.startsWith("--") || args.length !== 1)
  throw new Error(
    "Usage: node scripts/prepare-transcript.mjs [--format pi-jsonl-v1|opencode-export-v1] <file>",
  );
const { entries } = await readSession(path, format);
console.log(
  JSON.stringify(
    entries.flatMap(({ blocks }) => blocks),
    null,
    2,
  ),
);
