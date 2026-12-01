import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { branchOrigins } from "./pi-lineage.mjs";
import { walkPiBranch } from "./pi-session.mjs";
import { redactReviewText } from "./review-text.mjs";

const nonempty = (value) => typeof value === "string" && !!value.trim();
const timestamp = (value) =>
  nonempty(value) && Number.isFinite(Date.parse(value));

export async function readPiSession(path, through) {
  const [header, ...rows] = (await readFile(path, "utf8"))
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  if (
    header?.type !== "session" ||
    ![2, 3].includes(header.version) ||
    !nonempty(header.id) ||
    !nonempty(header.cwd) ||
    !isAbsolute(header.cwd) ||
    !timestamp(header.timestamp)
  )
    throw new Error(
      "Expected a Pi v2/v3 session header with ID, cwd and timestamp.",
    );

  const ids = new Set();
  for (const row of rows) {
    if (
      !nonempty(row?.type) ||
      !nonempty(row.id) ||
      ids.has(row.id) ||
      (row.parentId !== null && !nonempty(row.parentId)) ||
      !timestamp(row.timestamp)
    )
      throw new Error("Invalid Pi session entry or duplicate entry ID.");
    ids.add(row.id);
  }
  if (through !== undefined && !ids.has(through))
    throw new Error(`Unknown Pi branch endpoint: ${through}.`);
  const branch = walkPiBranch(rows, through, () => "Broken session branch.");
  const origins = await branchOrigins(path, header, branch);
  const calls = new Map();
  function localCallId(id) {
    if (!id) return undefined;
    if (!calls.has(id)) calls.set(id, `call-${calls.size + 1}`);
    return calls.get(id);
  }

  const entries = [];
  for (const row of branch) {
    if (row.type !== "message") continue;
    const { id, message } = row;
    if (!nonempty(message?.role)) throw new Error(`Invalid Pi message: ${id}.`);
    const { role, content } = message;
    const origin = origins?.get(id) ?? "unknown";
    const blocks = [];
    if (role === "toolResult") {
      blocks.push({
        id,
        role,
        call: localCallId(message.toolCallId),
        status: message.isError ? "error" : "returned",
        origin,
      });
    } else if (role === "user" || role === "assistant") {
      const parts =
        typeof content === "string"
          ? [{ type: "text", text: content }]
          : content;
      if (!Array.isArray(parts))
        throw new Error(`Invalid Pi message content: ${id}.`);
      for (const part of parts) {
        if (part?.type === "text" && nonempty(part.text))
          blocks.push({
            id,
            role,
            text: redactReviewText(part.text.trim()),
            origin,
          });
        if (part?.type === "toolCall")
          blocks.push({
            id,
            role,
            tool: part.name,
            call: localCallId(part.id),
            origin,
          });
      }
    }
    if (blocks.length)
      entries.push({ id, timestamp: row.timestamp, role, origin, blocks });
  }
  return {
    ...(origins === undefined && { missingParent: true }),
    nativeSessionId: header.id,
    cwd: header.cwd,
    startedAt: header.timestamp,
    entries,
  };
}
