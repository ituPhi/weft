import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { discover, inheritedEntries, readSource } from "./catalog-source.mjs";

function privatePath(dir) {
  if (!isAbsolute(dir))
    throw new Error("Expected an absolute cache directory.");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const owned = (st) => st.uid === process.getuid() && !(st.mode & 0o077);
  if (realpathSync(dir) !== resolve(dir) || !owned(statSync(dir)))
    throw new Error("Expected a private, owned catalog cache directory.");
  const path = join(dir, "catalog-v1.sqlite");
  const fd = openSync(
    path,
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || !owned(st))
      throw new Error("Expected a private catalog cache file.");
  } finally {
    closeSync(fd);
  }
  return path;
}

function refresh(db, config) {
  const coverage = {
    indexed: 0,
    unchanged: 0,
    incomplete: 0,
    excluded: 0,
    corrupt: 0,
    conflicting: 0,
  };
  const { files, projects } = discover(config, coverage);
  const remove = db.prepare("DELETE FROM sources WHERE key=?");
  for (const old of db
    .prepare("SELECT key,path,stamp,cwd FROM sources")
    .all()) {
    const file = files.get(old.path);
    if (file?.stamp === old.stamp && file.allowed.has(old.cwd)) {
      file.unchanged = true;
      coverage.unchanged++;
    } else remove.run(old.key);
  }
  const insert = db.prepare(
    "INSERT INTO sources(path,stamp,id,cwd,digest,parentPath,name,title) VALUES (?,?,?,?,?,?,?,?)",
  );
  const append = db.prepare(
    "INSERT INTO messages(source,id,role,date,body,folded) VALUES (?,?,?,?,?,?)",
  );
  const uncertain = new Set();
  for (const file of files.values()) {
    if (file.unchanged) continue;
    let source;
    try {
      source = readSource(file);
    } catch (error) {
      if (file.claimedId) uncertain.add(file.claimedId);
      if (error.incomplete) coverage.incomplete++;
      else if (
        error instanceof SyntaxError ||
        error.code === "ERR_ENCODING_INVALID_ENCODED_DATA"
      )
        coverage.corrupt++;
      else if (["EACCES", "EPERM", "ENOENT", "ELOOP"].includes(error.code))
        coverage.excluded++;
      else throw error;
      continue;
    }
    if (!source) {
      coverage.excluded++;
      continue;
    }
    const { id, cwd, digest, parentPath, name, title, messages } = source;
    const { lastInsertRowid: key } = insert.run(
      file.path,
      file.stamp,
      id,
      cwd,
      digest,
      parentPath,
      name,
      title,
    );
    for (const m of messages.values())
      append.run(key, m.id, m.role, m.date, m.text, m.text.toLowerCase());
  }

  const byPath = new Map();
  const copies = new Map();
  const sources = [];
  for (const source of db
    .prepare("SELECT * FROM sources ORDER BY path")
    .all()) {
    byPath.set(source.path, source);
    source.project = projects.get(source.cwd);
    if (!copies.has(source.id)) copies.set(source.id, new Map());
    const variants = copies.get(source.id);
    if (!variants.has(source.digest)) {
      variants.set(source.digest, source);
      sources.push(source);
    }
  }
  for (const source of byPath.values())
    source.conflict =
      uncertain.has(source.id) || copies.get(source.id).size > 1;
  linkParents(db, sources, byPath, files);
  coverage.indexed = byPath.size;
  coverage.conflicting = sources.filter((s) => s.conflict).length;
  coverage.skipped = coverage.excluded + coverage.incomplete + coverage.corrupt;
  return { sources, files, coverage };
}

// A fork is compared only when it or its authorized parent changes. Losing
// access to a parent restores the child's hits, never opens the declared path.
function linkParents(db, sources, byPath, files) {
  const reset = db.prepare("UPDATE messages SET inherited=0 WHERE source=?");
  const mark = db.prepare(
    "UPDATE messages SET inherited=1 WHERE source=? AND id=?",
  );
  const update = db.prepare(
    "UPDATE sources SET linked=?, verified=? WHERE key=?",
  );
  for (const child of sources) {
    if (!child.parentPath) continue;
    let parent = byPath.get(child.parentPath);
    if (
      child.conflict ||
      parent?.conflict ||
      parent?.cwd !== child.cwd ||
      parent.id === child.id
    )
      parent = undefined;
    const seen = new Set([child.path]);
    for (let p = parent; p; p = byPath.get(p.parentPath)) {
      if (seen.has(p.path)) {
        parent = undefined;
        break;
      }
      seen.add(p.path);
    }
    const linked = parent?.digest ?? null;
    if (linked !== child.linked) {
      reset.run(child.key);
      const shared =
        parent &&
        inheritedEntries(
          readSource(files.get(child.path)),
          readSource(files.get(parent.path)),
        );
      if (shared) for (const id of shared) mark.run(child.key, id);
      child.verified = Number(!!shared);
      child.linked = linked;
      update.run(linked, child.verified, child.key);
    }
    if (child.verified) child.parent = parent.id;
  }
}

export function withCatalog(config, operation) {
  const db = new DatabaseSync(privatePath(config.cacheDir), { timeout: 5000 });
  try {
    db.exec(`
      PRAGMA temp_store = MEMORY;
      PRAGMA secure_delete = ON;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS sources (
        key INTEGER PRIMARY KEY, path TEXT UNIQUE, stamp TEXT, id TEXT, cwd TEXT,
        digest TEXT, parentPath TEXT, name TEXT, title TEXT, linked TEXT, verified INTEGER
      );
      CREATE TABLE IF NOT EXISTS messages (
        source INTEGER REFERENCES sources(key) ON DELETE CASCADE,
        id TEXT, role TEXT, date TEXT, inherited INTEGER DEFAULT 0,
        body TEXT, folded TEXT, PRIMARY KEY(source, id)
      );`);
    const index = refresh(db, config);
    try {
      return operation(db, index);
    } finally {
      // A stale selection must not roll back a successful refresh.
      db.exec("COMMIT");
    }
  } finally {
    db.close();
  }
}
