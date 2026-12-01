// Generate invented conversations; never read from Pi session directories.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
const [dir] = process.argv.slice(2);
if (!dir) throw Error("Supply a new local fixture directory");
await mkdir(dir, { recursive: true });
for (const [name, text] of Object.entries({
  clear: "Should all worktrees share one database?",
  ambiguous:
    "Which design should we use: one database per worktree, or one shared database?",
})) {
  const entry = (id, role, text) => ({ id, role, text });
  const turns = [
    {
      id: "start",
      entries: [
        entry("start", "user", "Let’s settle database ownership."),
        entry("ask", "assistant", text),
      ],
    },
    {
      id: "answer",
      entries: [
        entry("answer", "user", "Yes."),
        entry("end", "assistant", "Thanks."),
      ],
    },
  ];
  await writeFile(
    join(dir, `${name}.json`),
    JSON.stringify(
      {
        version: 1,
        sessionId: `synthetic-${name}`,
        project: "/synthetic",
        leafId: "end",
        turns,
      },
      null,
      2,
    ),
    { flag: "wx" },
  );
}
