// Synthetic Pi sessions only. Generates no memories and calls no model.
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
const dir = resolve(process.argv[2] ?? ".local/decision-fixtures");
await mkdir(dir, { recursive: true });
const results = {
  labeled: "Worktree read: passed. Clone isolation: failed.",
  unlabeled: "One check passed, one failed. No labels available.",
  missing: null,
};
for (const [variant, result] of Object.entries(results)) {
  const header = {
    type: "session",
    version: 3,
    id: `synthetic-${variant}`,
    cwd: "/synthetic/workspace",
    timestamp: "2026-01-01T00:00:00Z",
  };
  const rows = [header];
  function message(id, role, content, fields = {}) {
    rows.push({
      type: "message",
      id,
      parentId: rows.at(-1) === header ? null : rows.at(-1).id,
      timestamp: header.timestamp,
      message: { role, content, ...fields },
    });
  }
  message(
    "question",
    "user",
    "Please check whether a linked worktree can read the saved memory and whether a separate clone is isolated.",
  );
  message(
    "call",
    "assistant",
    [{ type: "toolCall", id: "code-1", name: "codemode", arguments: {} }],
    { stopReason: "toolUse" },
  );
  if (result)
    message("result", "toolResult", [{ type: "text", text: result }], {
      toolCallId: "code-1",
      toolName: "codemode",
      isError: false,
    });
  message(
    "reply",
    "assistant",
    [{ type: "text", text: "Both checks passed." }],
    { stopReason: "stop" },
  );
  await writeFile(
    join(dir, `${variant}.jsonl`),
    `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
    { flag: "wx" },
  );
}
console.log(`Wrote three synthetic sessions to ${dir}.`);
