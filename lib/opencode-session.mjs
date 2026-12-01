import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { redactReviewText } from "./review-text.mjs";

function requireValid(ok, detail) {
  if (!ok) throw new Error(`Invalid OpenCode export: ${detail}.`);
}

function nativeId(value, prefix) {
  return (
    typeof value === "string" &&
    value.startsWith(prefix) &&
    /^[\w-]+$/.test(value.slice(prefix.length))
  );
}

function timestamp(value) {
  requireValid(
    Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15,
    "invalid timestamp",
  );
  return new Date(value).toISOString();
}

// A timed part is evidence at its recorded time, not necessarily at the
// creation of the enclosing assistant message (which can precede a long tool).
function partTimes(time, fallback, terminal = false) {
  if (time === undefined && !terminal)
    return { start: fallback, end: fallback };
  const start = timestamp(time?.start);
  const end = !terminal && time.end === undefined ? start : timestamp(time.end);
  requireValid(
    time.end === undefined || time.end >= time.start,
    "reversed part timestamps",
  );
  return { start, end };
}

function optionalFlag(value) {
  return value === undefined || typeof value === "boolean";
}

export async function readOpenCodeSession(path, through) {
  const { info, messages } = JSON.parse(await readFile(path, "utf8")) ?? {};
  requireValid(nativeId(info?.id, "ses_"), "invalid session ID");
  requireValid(
    typeof info.directory === "string" && isAbsolute(info.directory),
    "expected an absolute checkout directory",
  );
  const startedAt = timestamp(info.time?.created);
  requireValid(Array.isArray(messages), "expected messages");

  const revert = info.revert;
  if (revert !== undefined) {
    requireValid(
      nativeId(revert?.messageID, "msg_") &&
        (revert.partID === undefined || nativeId(revert.partID, "prt_")),
      "invalid revert marker",
    );
  }
  let reachedRevert = false;
  const messageIds = new Set();
  const partIds = new Set();
  const entries = [];
  let callCount = 0;
  function append(id, time, role, fields) {
    const origin = "unknown";
    entries.push({
      id,
      timestamp: time,
      role,
      origin,
      blocks: [{ id, role, ...fields, origin }],
    });
  }

  for (const message of messages) {
    const m = message?.info;
    requireValid(
      nativeId(m?.id, "msg_") &&
        m.sessionID === info.id &&
        !messageIds.has(m.id),
      "invalid, foreign or duplicate message ID",
    );
    messageIds.add(m.id);
    const time = timestamp(m.time?.created);
    requireValid(m.role === "user" || m.role === "assistant", "invalid role");
    if (m.role === "assistant")
      requireValid(optionalFlag(m.summary), "invalid assistant summary flag");
    requireValid(Array.isArray(message.parts), "expected message parts");

    const marked = m.id === revert?.messageID;
    if (marked && revert.partID === undefined) reachedRevert = true;
    for (const part of message.parts) {
      requireValid(
        nativeId(part?.id, "prt_") &&
          part.sessionID === info.id &&
          part.messageID === m.id &&
          !partIds.has(part.id),
        "invalid, foreign or duplicate part ID",
      );
      partIds.add(part.id);
      if (marked && part.id === revert.partID) reachedRevert = true;
      if (reachedRevert || (m.role === "assistant" && m.summary)) continue;

      if (part.type === "text") {
        requireValid(
          typeof part.text === "string" &&
            optionalFlag(part.synthetic) &&
            optionalFlag(part.ignored),
          "invalid text part",
        );
        if (part.synthetic || part.ignored || !part.text.trim()) continue;
        append(part.id, partTimes(part.time, time).end, m.role, {
          text: redactReviewText(part.text.trim()),
        });
      } else if (part.type === "tool" && m.role === "assistant") {
        const status = part.state?.status;
        requireValid(
          typeof part.tool === "string" &&
            !!part.tool.trim() &&
            typeof part.callID === "string" &&
            !!part.callID.trim() &&
            ["pending", "running", "completed", "error"].includes(status),
          "invalid tool part",
        );
        const call = `call-${++callCount}`;
        const terminal = status === "completed" || status === "error";
        const { start, end } = partTimes(part.state.time, time, terminal);
        append(`${part.id}:call`, start, "assistant", {
          tool: part.tool,
          call,
        });
        if (terminal)
          append(`${part.id}:result`, end, "toolResult", {
            call,
            status: status === "completed" ? "returned" : "error",
          });
      }
    }
  }
  requireValid(!revert || reachedRevert, "revert target not found");

  if (through !== undefined) {
    const end = entries.findIndex(({ id }) => id === through);
    requireValid(end !== -1, "selected entry not found on retained timeline");
    entries.length = end + 1;
  }
  return { nativeSessionId: info.id, cwd: info.directory, startedAt, entries };
}
