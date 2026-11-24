import { readFile } from "node:fs/promises";

const [file, port, leafId] = process.argv.slice(2);
if (
  !file ||
  !/^\d+$/.test(port ?? "") ||
  Number(port) < 1 ||
  Number(port) > 65535
) {
  console.error(
    "Usage: node scripts/replay-session.mjs <session.jsonl> <Weft port> [leaf entry ID]",
  );
  process.exit(1);
}
const endpoint = `http://127.0.0.1:${Number(port)}/messages`;

async function replay() {
  const source = await readFile(file, "utf8");
  const [header, ...entries] = source
    .trimEnd()
    .split(/\r?\n/)
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new Error(`Invalid JSON on line ${index + 1}.`);
      }
    });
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

  // A JSONL file can hold alternate timelines. Only walk the chosen leaf's ancestors.
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const branch = [];
  const visited = new Set();
  for (let id = leafId ?? entries.at(-1)?.id ?? null; id !== null; ) {
    const entry = byId.get(id);
    if (!entry || visited.has(id))
      throw new Error(`Invalid branch at entry ${id}.`);
    visited.add(id);
    branch.push(entry);
    id = entry.parentId;
  }
  branch.reverse();

  const messages = [];
  for (const entry of branch) {
    if (entry.type !== "message") continue;
    const { role, content } = entry.message;
    if (role !== "user" && role !== "assistant") continue;
    const text =
      typeof content === "string"
        ? content
        : content
            .flatMap((block) => (block.type === "text" ? [block.text] : []))
            .join("\n");
    if (!text.trim()) continue;
    messages.push({
      sessionId: header.id,
      entryId: entry.id,
      project: header.cwd,
      role,
      timestamp: entry.timestamp,
      text,
    });
  }

  let sent = 0;
  let failed = 0;
  try {
    for (const message of messages) {
      // Wait for each write before sending the next one, so arrival order matches the branch.
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(message),
        redirect: "error",
        signal: AbortSignal.timeout(3000),
      });
      await response.body?.cancel();
      if (!response.ok)
        throw new Error(
          `Weft returned HTTP ${response.status} for entry ${message.entryId}.`,
        );
      sent++;
    }
  } catch (error) {
    failed = 1;
    throw error;
  } finally {
    console.log(
      `Sent ${sent}, skipped ${branch.length - messages.length}, failed ${failed}, not attempted ${messages.length - sent - failed}.`,
    );
  }
}

try {
  await replay();
} catch (error) {
  console.error(`Replay stopped: ${error.message}`);
  process.exitCode = 1;
}
