import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  readdir,
  realpath,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const outputDir = fileURLToPath(new URL("../.local/", import.meta.url));
const safeText = (value) =>
  String(value)
    .replace(/[\p{C}\s]+/gu, " ")
    .trim();

async function describe(path, project) {
  const stream = createReadStream(path, { encoding: "utf8" });
  let header;
  try {
    for await (const line of createInterface({
      input: stream,
      crlfDelay: Infinity,
    })) {
      const entry = JSON.parse(line);
      if (!header) {
        if (entry.type !== "session" || !entry.id || entry.cwd !== project)
          return;
        header = entry;
      } else if (entry.message?.role === "user") {
        const content = entry.message.content;
        const text =
          typeof content === "string"
            ? content
            : content
                .filter((b) => b.type === "text")
                .map((b) => b.text)
                .join(" ");
        return {
          id: header.id,
          date: header.timestamp,
          parent: Boolean(header.parentSession),
          parentPath:
            typeof header.parentSession === "string" && header.parentSession
              ? resolve(dirname(path), header.parentSession)
              : undefined,
          title: safeText(text).slice(0, 240),
          path,
        };
      }
    }
  } finally {
    stream.destroy();
  }
}

async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function discover(project, roots) {
  const bucket = `--${project.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  const groups = new Map();
  for (const root of new Set(roots)) {
    const dir = join(root, bucket);
    let names;
    try {
      names = await readdir(dir);
    } catch (e) {
      if (e.code === "ENOENT") continue;
      throw e;
    }
    for (const name of names.filter((n) => n.endsWith(".jsonl")).sort()) {
      let row;
      try {
        row = await describe(join(dir, name), project);
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        console.error(`Skipping malformed JSONL: ${safeText(name)}`);
        continue;
      }
      if (!row) continue;
      const copies = groups.get(row.id) ?? [];
      copies.push(row);
      groups.set(row.id, copies);
    }
  }
  const rows = [];
  for (const copies of groups.values()) {
    if (copies.length === 1) {
      rows.push(copies[0]);
      continue;
    }
    const variants = new Map();
    for (const copy of copies) variants.set(await digest(copy.path), copy);
    for (const copy of variants.values())
      rows.push({ ...copy, conflict: variants.size > 1 });
  }
  return rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

// Display declared parentage only. Evidence inheritance is checked at preparation.
export function sessionTree(rows) {
  const byPath = new Map(rows.map((row) => [row.path, row]));
  const children = new Map();
  const roots = [];
  for (const row of rows) {
    const parent = byPath.get(row.parentPath);
    if (!parent) roots.push(row);
    else {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(row);
    }
  }
  const result = [];
  const seen = new Set();
  function visit(row, indent, label) {
    if (seen.has(row)) return;
    seen.add(row);
    result.push({ row, label });
    const group = children.get(row) ?? [];
    group.forEach((child, i) => {
      const last = i === group.length - 1;
      visit(
        child,
        indent + (last ? "   " : "│  "),
        indent + (last ? "└─ " : "├─ "),
      );
    });
  }
  for (const root of roots)
    visit(root, "", root.parent ? "[parent not listed] " : "");
  // Malformed cycles must not hide rows or recurse forever.
  for (const row of rows)
    if (!seen.has(row)) visit(row, "", "[invalid lineage] ");
  return result;
}

export async function pickSessions(target) {
  const project = await realpath(resolve(target));
  if (!(await stat(project)).isDirectory())
    throw new Error("Expected a project directory.");
  const roots = process.env.PI_CODING_AGENT_SESSION_DIR
    ? [process.env.PI_CODING_AGENT_SESSION_DIR]
    : ["agent", "agent-personal"].map((profile) =>
        join(homedir(), ".pi", profile, "sessions"),
      );
  const rows = await discover(project, roots);
  if (!rows.length) {
    console.log("No sessions with user messages for this exact checkout.");
    return;
  }
  const tree = sessionTree(rows);
  const lines = tree.map(({ row: r, label }, i) =>
    [
      i,
      safeText(r.date).slice(0, 10),
      label + (r.title || "(no text)"),
      safeText(r.id),
      ...(r.conflict ? ["DIFFERING COPY", safeText(r.path)] : []),
    ].join("\t"),
  );
  // fzf owns the terminal; stdout carries only the rows the user accepted.
  const pick = spawnSync(
    "fzf",
    [
      "--multi",
      "--no-sort",
      "--delimiter=\t",
      "--with-nth=2..",
      "--layout=reverse",
      "--header=Grouped by parent · Newest first within each group\nTab marks one session (not its children) · Enter saves · Esc cancels",
    ],
    {
      input: lines.join("\n"),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "inherit"],
      env: { ...process.env, FZF_DEFAULT_OPTS: "", FZF_DEFAULT_OPTS_FILE: "" },
    },
  );
  if (pick.error?.code === "ENOENT")
    throw new Error(
      "The session picker needs fzf. Install fzf and retry, or provide an absolute Pi session .jsonl path directly. No new selection was saved.",
    );
  if (pick.error) throw new Error(`Could not start fzf: ${pick.error.message}`);
  if ([1, 130].includes(pick.status)) {
    console.log("No selection saved.");
    return;
  }
  if (pick.status !== 0) throw new Error("fzf did not finish successfully.");
  const sessions = pick.stdout
    .trimEnd()
    .split("\n")
    .map((line) => tree[Number(line.split("\t")[0])].row)
    .map((r) => ({ sessionId: r.id, path: r.path }));
  if (new Set(sessions.map((s) => s.sessionId)).size !== sessions.length)
    throw new Error("Select only one copy per session ID. Nothing saved.");
  return { version: 1, project, sessions };
}

async function main() {
  if (process.argv.length !== 3)
    throw new Error("Usage: pnpm run sessions <project-directory>");
  const selection = await pickSessions(process.argv[2]);
  if (!selection) return;
  const { sessions } = selection;
  const output = join(outputDir, "selected-sessions.json");
  const tmp = `${output}.${randomUUID()}.tmp`;
  await mkdir(dirname(output), { recursive: true });
  await writeFile(tmp, `${JSON.stringify(selection, null, 2)}\n`, {
    mode: 0o600,
    flag: "wx",
  });
  await rename(tmp, output);
  console.log(`Saved ${sessions.length} selected session(s) to ${output}`);
  console.log(
    "Only the selection was saved. Nothing was uploaded or imported.",
  );
  console.log(
    `Next, tell your agent: “Prepare the sessions listed in ${output} for local review. Show me what would be sent, then stop.”`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
