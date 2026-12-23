import { hash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { withCatalog } from "./catalog-cache.mjs";
import { readSource, timeline } from "./catalog-source.mjs";

function integer(value, min = 0) {
  if (!Number.isSafeInteger(value) || value < min)
    throw new Error("Expected a valid page or hit number.");
  return value;
}

function filters(req) {
  if (req.role !== undefined && !["user", "assistant"].includes(req.role))
    throw new Error("Expected role user or assistant.");
  const query = (req.query ?? "").trim().toLowerCase();
  const terms = [...query.matchAll(/"([^"]*)"|[^\s"]+/g)]
    .map(([token, phrase]) => (phrase ?? token).trim())
    .filter(Boolean);
  if (terms.length > 64 || (query && !terms.length))
    throw new Error("Expected 1–64 search terms.");
  return {
    terms,
    phrase: terms.join(" "),
    since: req.since === undefined ? "" : new Date(req.since).toISOString(),
    until:
      req.until === undefined ? "\uffff" : new Date(req.until).toISOString(),
    role: req.role,
  };
}

function reference(s) {
  return hash(
    "sha256",
    JSON.stringify([s.path, s.id, s.cwd, s.stamp, s.digest, s.linked]),
    "base64url",
  );
}

function snippet(text, terms) {
  const at = terms.length ? text.toLowerCase().indexOf(terms[0]) : 0;
  const start = Math.max(0, at - 64);
  return (
    (start ? "…" : "") +
    text
      .slice(start, start + 200)
      .replace(/\s+/g, " ")
      .trim() +
    (text.length > start + 200 ? "…" : "")
  );
}

// Plain substring matching keeps punctuation, one-character terms and quotes
// literal. Bind every input, including the list of authorized source keys.
function passages(db, keys, { terms, phrase, role, since, until }, grouped) {
  const where = ["source IN (SELECT value FROM json_each(?))"];
  const params = [JSON.stringify(keys)];
  let exact = "'1'";
  if (role) {
    where.push("role=?");
    params.push(role);
  }
  if (terms.length) {
    where.push("NOT inherited", "date BETWEEN ? AND ?");
    params.push(since, until);
    for (const term of terms) {
      where.push("instr(folded, ?)");
      params.push(term);
    }
    if (terms.length > 1) {
      exact = "(instr(folded, ?) > 0)";
      params.unshift(phrase);
    }
  }
  // SQLite's single max() takes the other columns from the maximizing
  // row. Use the same unique rank for stepping through a single session.
  const rank = `${exact} || date || id`;
  const columns = grouped ? `count(*) hits, max(${rank}) rank` : `${rank} rank`;
  return db
    .prepare(`SELECT source,id,date,${columns} FROM messages
    WHERE ${where.join(" AND ")}
    ${grouped ? "GROUP BY source" : "ORDER BY rank DESC"}`)
    .all(...params);
}

function byRank(a, b) {
  if (a.exact !== b.exact) return b.exact - a.exact;
  if (a.date !== b.date) return a.date > b.date ? -1 : 1;
  return a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0;
}

function results(db, sources, filter, grouped) {
  const { since, until, terms, phrase, role } = filter;
  const found = passages(
    db,
    sources.map((s) => s.key),
    filter,
    grouped,
  );
  const matches = new Map();
  for (const hit of found) {
    if (!matches.has(hit.source)) matches.set(hit.source, []);
    matches.get(hit.source).push(hit);
  }
  const rows = [];
  const latest = db.prepare(
    "SELECT id,date FROM messages WHERE source=? ORDER BY date DESC,id DESC LIMIT 1",
  );
  for (const source of sources) {
    const hits = matches.get(source.key);
    const name = source.name.toLowerCase();
    const titleOnly =
      !hits && !role && terms.length && terms.every((t) => name.includes(t));
    const best = titleOnly ? latest.get(source.key) : hits?.[0];
    if (!best || best.date < since || best.date > until) continue;
    rows.push({
      source,
      ref: reference(source),
      date: best.date,
      titleOnly,
      exact: Number(titleOnly ? name.includes(phrase) : best.rank[0]),
      hits: titleOnly || !terms.length ? 1 : (best.hits ?? hits.length),
      entries: titleOnly ? [best] : hits,
    });
  }
  return rows.sort(byRank);
}

function search(db, sources, req, filter) {
  const offset = integer(req.offset ?? 0);
  const limit = Math.min(100, integer(req.limit ?? 30, 1));
  const found = results(db, sources, filter, true);
  const body = db.prepare("SELECT body FROM messages WHERE source=? AND id=?");
  const rows = found
    .slice(offset, offset + limit)
    .map(({ source, ref, date, titleOnly, hits, entries }) => {
      const { key, id, title, project, cwd, parent, conflict } = source;
      return {
        ref,
        id,
        title,
        project,
        cwd,
        date,
        hits,
        snippet: titleOnly
          ? `Title: ${snippet(source.name, filter.terms)}`
          : snippet(body.get(key, entries[0].id).body, filter.terms),
        ...(parent && { parent }),
        ...(conflict && { conflict }),
      };
    });
  return { rows, total: found.length };
}

export async function catalog(req, config) {
  if (!["search", "refresh", "context", "resolve"].includes(req.op))
    throw new Error("Unknown catalog operation.");
  return withCatalog(config, (db, { sources, files, coverage }) => {
    if (req.op === "refresh") return coverage;
    const selected = sources.filter(
      (s) =>
        (req.project === undefined || s.project === req.project) &&
        (req.cwd === undefined || s.cwd === req.cwd),
    );
    if (req.op === "search")
      return {
        ...search(db, selected, req, filters(req)),
        coverage,
        scopes: config.scopes,
      };
    const source = selected.find((s) => reference(s) === req.ref);
    if (!source)
      throw new Error("Stale, missing or unauthorized session reference.");
    if (source.conflict)
      throw new Error("Ambiguous session: conflicting copies.");
    const { id, cwd, path } = source;
    const current = readSource(files.get(path));
    if (
      current?.digest !== source.digest ||
      current.id !== id ||
      current.cwd !== cwd
    )
      throw new Error("Stale session identity.");
    if (req.op === "resolve") {
      if (
        !statSync(cwd, { throwIfNoEntry: false })?.isDirectory() ||
        realpathSync(cwd) !== cwd
      )
        throw new Error("Missing or changed checkout.");
      return { id, cwd, path };
    }
    const hit = integer(req.hit ?? 0);
    const [row] = results(db, [source], filters(req), false);
    if (!row || hit >= row.hits) throw new Error("No such matching passage.");
    return {
      hit,
      hits: row.hits,
      ...timeline(current, row.entries[hit].id, !row.titleOnly),
    };
  });
}
