// Print a local review copy. This script never calls a model.
import { readFile } from "node:fs/promises";
import { branchOrigins } from "../lib/pi-lineage.mjs";
import { redactPiText, walkPiBranch } from "../lib/pi-session.mjs";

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

const branch = walkPiBranch(entries, undefined, () => "Broken session branch.");

const origins = await branchOrigins(path, header, branch);
const callIds = new Map();
function localCallId(id) {
  if (!id) return undefined;
  if (!callIds.has(id)) callIds.set(id, `call-${callIds.size + 1}`);
  return callIds.get(id);
}

const transcript = [];
for (const { id, type, message } of branch) {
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
      transcript.push({ id, role, text: redactPiText(block.text.trim()) });
    if (block.type === "toolCall")
      transcript.push({
        id,
        role,
        tool: block.name,
        call: localCallId(block.id),
      });
  }
}
for (const block of transcript) block.origin = origins.get(block.id);
console.log(JSON.stringify(transcript, null, 2));
