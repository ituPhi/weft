// Print a local review copy. This script never calls a model.
import { readFile } from "node:fs/promises";

const [path] = process.argv.slice(2);
if (!path)
  throw new Error("Usage: node scripts/prepare-transcript.mjs <session.jsonl>");
const rows = (await readFile(path, "utf8"))
  .trimEnd()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line));
const [header, ...entries] = rows;
if (header.type !== "session" || ![2, 3].includes(header.version))
  throw new Error("Expected a Pi v2/v3 session.");

// Follow just the branch ending at the final recorded entry.
const byId = new Map(entries.map((entry) => [entry.id, entry]));
const branch = [];
const seen = new Set();
for (let id = entries.at(-1)?.id ?? null; id !== null; ) {
  if (!byId.has(id) || seen.has(id)) throw new Error("Broken session branch.");
  seen.add(id);
  const entry = byId.get(id);
  branch.push(entry);
  id = entry.parentId;
}

function redact(text) {
  return text
    .replace(/https?:\/\/[^\s)]+/gi, "[URL omitted]")
    .replace(
      /\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,})\b/g,
      "[credential omitted]",
    );
}

const callIds = new Map();
function localCallId(id) {
  if (!id) return undefined;
  if (!callIds.has(id)) callIds.set(id, `call-${callIds.size + 1}`);
  return callIds.get(id);
}

const transcript = [];
for (const { id, type, message } of branch.reverse()) {
  if (type !== "message") continue;
  const { role, content } = message;
  if (role === "toolResult") {
    transcript.push({
      id,
      role,
      call: localCallId(message.toolCallId),
      status: message.isError ? "error" : "returned",
    });
    continue;
  }
  if (role !== "user" && role !== "assistant") continue;
  const blocks =
    typeof content === "string" ? [{ type: "text", text: content }] : content;
  for (const block of blocks) {
    if (block.type === "text" && block.text.trim())
      transcript.push({ id, role, text: redact(block.text.trim()) });
    if (block.type === "toolCall")
      transcript.push({
        id,
        role,
        tool: block.name,
        call: localCallId(block.id),
      });
  }
}
console.log(JSON.stringify(transcript, null, 2));
