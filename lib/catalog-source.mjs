import { hash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { walkPiBranch } from "./pi-session.mjs";
import { redactReviewText } from "./review-text.mjs";

const nonempty = (s) => typeof s === "string" && s.trim().length > 0;
const revision = (st) =>
  [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":");

export function discover({ root, scopes }, coverage) {
  if (!isAbsolute(root) || realpathSync(root) !== resolve(root))
    throw new Error("Expected a canonical sessions root.");
  const buckets = new Map();
  const projects = new Map();
  for (const { project, cwd } of scopes) {
    if (!nonempty(project) || !isAbsolute(cwd) || projects.has(cwd))
      throw new Error("Expected unique authorized checkouts.");
    projects.set(cwd, project);
    // Same encoding as the reviewed picker. It is lossy: always check cwd too.
    const bucket = join(
      root,
      `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`,
    );
    if (!buckets.has(bucket)) buckets.set(bucket, new Set());
    buckets.get(bucket).add(cwd);
  }
  const files = new Map();
  for (const [bucket, allowed] of buckets) {
    const dir = lstatSync(bucket, { throwIfNoEntry: false });
    if (!dir) continue;
    if (!dir.isDirectory()) {
      coverage.excluded++;
      continue;
    }
    for (const name of readdirSync(bucket)) {
      if (!name.endsWith(".jsonl")) continue;
      const path = join(bucket, name);
      const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (!st?.isFile() || st.nlink !== 1n) {
        coverage.excluded++;
        continue;
      }
      files.set(path, { path, stamp: revision(st), allowed });
    }
  }
  return { files, projects };
}

function readStable({ path, stamp }) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const current = () => revision(fstatSync(fd, { bigint: true }));
    if (current() !== stamp || realpathSync(path) !== path)
      throw new Error("Stale session path.");
    const raw = readFileSync(fd);
    if (current() !== stamp) throw new Error("Session changed while reading.");
    return raw;
  } finally {
    closeSync(fd);
  }
}

// Drop injected bodies before masking or deriving titles, including unfinished
// blocks. Keep the user's actual question following a file or skill expansion.
function visibleText(text) {
  const stack = [];
  let start = 0;
  let body = "";
  for (const tag of text.matchAll(/<(\/?)(file|skill|attachment)\b[^>]*>/gi)) {
    const type = tag[2].toLowerCase();
    if (!tag[1]) {
      if (!stack.length) body += `${text.slice(start, tag.index)} `;
      stack.push(type);
    } else if (stack.at(-1) === type) {
      stack.pop();
      start = tag.index + tag[0].length;
    }
  }
  if (!stack.length) body += text.slice(start);
  return redactReviewText(
    body.replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : "")).trim(),
  );
}

function messageText({ role, content }) {
  if (!nonempty(role)) throw new SyntaxError();
  if (role !== "user" && role !== "assistant") return "";
  if (typeof content === "string") return visibleText(content);
  if (!Array.isArray(content)) throw new SyntaxError();
  return visibleText(
    content
      .filter((part) => part?.type === "text" && nonempty(part.text))
      .map((part) => part.text)
      .join("\n"),
  );
}

function date(value) {
  if (!nonempty(value) || !Number.isFinite(Date.parse(value)))
    throw new SyntaxError();
  return new Date(value).toISOString();
}

export function readSource(file) {
  const raw = readStable(file);
  const lines = new TextDecoder("utf-8", { fatal: true })
    .decode(raw)
    .trimEnd()
    .split(/\r?\n/);
  const parse = (line, i) => {
    try {
      return JSON.parse(line);
    } catch (error) {
      if (i === lines.length - 1 && raw.at(-1) !== 10) error.incomplete = true;
      throw error;
    }
  };
  const header = parse(lines[0], 0);
  if (
    header?.type !== "session" ||
    ![2, 3].includes(header.version) ||
    !nonempty(header.id) ||
    /\p{Cc}/u.test(header.id) ||
    !nonempty(header.cwd)
  )
    throw new SyntaxError();
  const { id, cwd, parentSession } = header;
  if (!file.allowed.has(cwd)) return;
  // Even a partial second copy with a readable header blocks handoff.
  file.claimedId = id;
  date(header.timestamp);
  const bucket = dirname(file.path);
  const parent = nonempty(parentSession)
    ? resolve(bucket, parentSession)
    : null;
  const parentPath = parent && dirname(parent) === bucket ? parent : null;
  const entries = new Map();
  const messages = new Map();
  let name = "";
  let firstUser = "";
  for (let i = 1; i < lines.length; i++) {
    const row = parse(lines[i], i);
    if (
      !nonempty(row?.id) ||
      /\p{Cc}/u.test(row.id) ||
      entries.has(row.id) ||
      !nonempty(row.type) ||
      row.type === "session" ||
      (row.parentId !== null && !entries.has(row.parentId))
    )
      throw new SyntaxError();
    entries.set(row.id, row);
    const timestamp = date(row.timestamp);
    if (row.type === "session_info")
      name = nonempty(row.name) ? visibleText(row.name) : "";
    if (row.type !== "message") continue;
    const text = messageText(row.message ?? {});
    if (!text) continue;
    const { role } = row.message;
    messages.set(row.id, { id: row.id, role, date: timestamp, text });
    if (role === "user" && !firstUser) firstUser = text;
  }
  const title = (name || firstUser || "(Untitled)")
    .replace(/\s+/g, " ")
    .slice(0, 240);
  return {
    id,
    cwd,
    parentPath,
    name,
    title,
    entries,
    messages,
    digest: hash("sha256", raw),
  };
}

// Only compare already authorized sources. As in pi-lineage, matching visible
// text isn't proof: require identical raw entries and an unbroken prefix.
export function inheritedEntries(child, parent) {
  const shared = new Set();
  for (const [id, entry] of child.entries) {
    if (!parent.entries.has(id)) continue;
    if (
      (entry.parentId !== null && !shared.has(entry.parentId)) ||
      !isDeepStrictEqual(entry, parent.entries.get(id))
    )
      return;
    shared.add(id);
  }
  return shared;
}

export function timeline({ entries, messages }, target, match) {
  const rows = [...entries.values()];
  const current = walkPiBranch(rows);
  const before = walkPiBranch(rows, target)
    .map((e) => messages.get(e.id))
    .filter(Boolean)
    .slice(-3);
  const next = new Map();
  for (const { id, parentId } of rows)
    next.set(parentId, next.has(parentId) ? null : id);
  const after = [];
  // Stop at the first split, even if the split is at a non-message entry.
  for (let id = next.get(target); id && after.length < 2; id = next.get(id))
    if (messages.has(id)) after.push(messages.get(id));
  return {
    messages: [...before, ...after].map(({ id, role, text }) => ({
      id,
      role,
      text,
      match: match && id === target,
    })),
    historical: !current.some(({ id }) => id === target),
  };
}
