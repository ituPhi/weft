import { readFile } from "node:fs/promises";
import { redactPiText, walkPiBranch } from "./pi-session.mjs";

const TOOL_TEXT_LIMIT = 2000;

function contentBlocks(content) {
  return typeof content === "string"
    ? [{ type: "text", text: content }]
    : (content ?? []);
}

function toolResultPreview(content) {
  const text = redactPiText(
    contentBlocks(content)
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim(),
  );
  if (!text) return {};
  if (text.length <= TOOL_TEXT_LIMIT) return { text };
  // Avoid cutting a surrogate pair at the preview boundary.
  return {
    text: text.slice(0, TOOL_TEXT_LIMIT).replace(/[\uD800-\uDBFF]$/u, ""),
    truncated: true,
  };
}

// Prepare locally: the returned text still needs human review before sharing.
export async function prepareDecisionReview(path, leafId) {
  const [header, ...entries] = (await readFile(path, "utf8"))
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  if (
    header?.type !== "session" ||
    ![2, 3].includes(header.version) ||
    !header.id ||
    !header.cwd
  ) {
    throw new Error(
      "Expected a Pi v2 or v3 session header with an ID and working directory.",
    );
  }

  const branch = walkPiBranch(entries, leafId);
  const turns = [];
  const pendingCalls = new Map();
  let callCount = 0;
  let turn;
  let complete = false;

  for (const { id, type, message } of branch) {
    if (type !== "message") continue;
    const { role, content } = message;
    if (role === "user") {
      if (complete) turns.push(turn);
      turn = { id, entries: [] };
      pendingCalls.clear();
      complete = false;
    }
    if (!turn) continue;

    if (role === "toolResult") {
      complete = false;
      const matched = pendingCalls.get(message.toolCallId);
      if (!matched) continue;
      pendingCalls.delete(message.toolCallId);
      // Wrapper tools (such as parallel) record one outer result. Their text is
      // not a source of separately citable calls or individual statuses.
      turn.entries.push({
        id,
        role,
        ...matched,
        status: message.isError ? "error" : "returned",
        ...toolResultPreview(content),
      });
      continue;
    }
    if (role !== "user" && role !== "assistant") continue;

    let madeCall = false;
    for (const block of contentBlocks(content)) {
      if (block.type === "text" && block.text.trim()) {
        turn.entries.push({ id, role, text: redactPiText(block.text.trim()) });
      } else if (role === "assistant" && block.type === "toolCall") {
        madeCall = true;
        const call = { tool: block.name, call: `call-${++callCount}` };
        pendingCalls.set(block.id, call);
        turn.entries.push({ id, role, ...call });
      }
    }
    // A final reply completes the conversation turn, not the evidence. A
    // missing result stays missing; never infer it from the assistant's reply.
    complete =
      role === "assistant" && message.stopReason === "stop" && !madeCall;
  }
  if (complete) turns.push(turn);

  return {
    version: 1,
    sessionId: header.id,
    project: header.cwd,
    leafId: branch.at(-1)?.id ?? null,
    turns,
  };
}
