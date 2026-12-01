import { isDeepStrictEqual } from "node:util";

const signalNames = [
  "decision",
  "constraint",
  "observed_result",
  "open_question",
];
const unsupported = "no_supported_relation";
const relations = ["answers", "clarifies", "corrects", "confirms", unsupported];

async function rows(conn, cypher, params) {
  const result = params
    ? await conn.execute(await conn.prepare(cypher), params)
    : await conn.query(cypher);
  try {
    return await result.getAll();
  } finally {
    result.close();
  }
}

// The caller owns the connection and must serialize access, including reads.
async function transaction(conn, write) {
  await rows(conn, "BEGIN TRANSACTION");
  try {
    await write();
    await rows(conn, "COMMIT");
  } catch (error) {
    await rows(conn, "ROLLBACK").catch(() => {});
    throw error;
  }
}

const nonempty = (value) => typeof value === "string" && value.trim() !== "";
const entryKey = (sessionId, id) => JSON.stringify([sessionId, id]);
const pairKey = (from, to) => JSON.stringify([from, to]);

function reviewedEntries(turn) {
  if (!nonempty(turn?.id) || !Array.isArray(turn.entries))
    throw new Error("Invalid reviewed turn.");
  const byId = new Map();
  for (const block of turn.entries) {
    if (!nonempty(block?.id) || !nonempty(block.role))
      throw new Error("Invalid reviewed entry.");
    if (!byId.has(block.id))
      byId.set(block.id, {
        id: block.id,
        role: block.role,
        turnId: turn.id,
        blocks: [],
      });
    const entry = byId.get(block.id);
    if (entry.role !== block.role)
      throw new Error("Conflicting reviewed entry roles.");
    entry.blocks.push(block);
  }
  return [...byId.values()].map((entry) => ({
    ...entry,
    text: entry.blocks
      .map(({ text }) => text)
      .filter(nonempty)
      .join("\n"),
  }));
}

function choice(answer, options) {
  if (
    !options.includes(answer?.choice) ||
    !Array.isArray(answer.probabilities) ||
    !answer.probabilities.length
  )
    throw new Error("Invalid classifier choice or scores.");
  const scores = new Map();
  for (const { value, probability } of answer.probabilities) {
    if (
      !options.includes(value) ||
      scores.has(value) ||
      !Number.isFinite(probability) ||
      probability < 0 ||
      probability > 1
    )
      throw new Error("Invalid classifier score.");
    scores.set(value, { value, probability });
  }
  if (!scores.has(answer.choice)) throw new Error("Missing chosen score.");
  return {
    choice: answer.choice,
    probabilities: options
      .filter((value) => scores.has(value))
      .map((value) => scores.get(value)),
  };
}

function signalChoices(signals) {
  if (!signals || typeof signals !== "object" || Array.isArray(signals))
    throw new Error("Invalid classifier signals.");
  return Object.fromEntries(
    Object.entries(signals).map(([name, answer]) => {
      if (!signalNames.includes(name))
        throw new Error("Unknown classifier signal.");
      return [name, choice(answer, ["yes", "no"])];
    }),
  );
}

function observations(context, signals) {
  const recent = (context.previousTurns ?? [])
    .slice(-2)
    .flatMap(reviewedEntries);
  const current = reviewedEntries(context.currentTurn);
  const entries = new Map();
  for (const entry of [...recent, ...current]) {
    if (entries.has(entry.id))
      throw new Error("Duplicate reviewed entry ID across turns.");
    entries.set(entry.id, entry);
  }
  const sources = current.filter(({ text }) => text);
  const currentIds = new Set(sources.map(({ id }) => id));
  const pairs = new Set();
  // Match the classifier window: at most four text sources before each current source.
  const earlier = recent.filter(({ text }) => text);
  for (const { id } of sources) {
    for (const { id: prior } of earlier.slice(-4))
      pairs.add(pairKey(id, prior));
    earlier.push(entries.get(id));
  }

  if (
    !Array.isArray(signals?.standalone) ||
    !Array.isArray(signals.comparisons)
  )
    throw new Error("Expected standalone and comparison classifier output.");
  const findings = [];
  const standaloneIds = new Set();
  for (const result of signals.standalone) {
    const { entryId } = result;
    if (!currentIds.has(entryId) || standaloneIds.has(entryId))
      throw new Error("Invalid or duplicate standalone source.");
    standaloneIds.add(entryId);
    findings.push({
      kind: "standalone",
      judgment: { signals: signalChoices(result.signals) },
      evidence: [entries.get(entryId)],
    });
  }
  const supported = new Map();
  for (const result of signals.comparisons) {
    const { from, to } = result;
    const key = pairKey(from, to);
    if (!pairs.delete(key))
      throw new Error("Invalid or duplicate directed comparison sources.");
    const relation = choice(result.relation, relations);
    if (relation.choice === unsupported && result.signals != null)
      throw new Error("Unsupported comparisons cannot carry signals.");
    const judgment = {
      relation,
      signals:
        relation.choice === unsupported ? null : signalChoices(result.signals),
    };
    findings.push({
      kind: "pair",
      judgment,
      evidence: [entries.get(from), entries.get(to)],
    });
    if (relation.choice !== unsupported) supported.set(key, judgment);
  }
  // Comparisons are authoritative; edges, when supplied, must agree with them.
  if (signals.edges !== undefined) {
    if (
      !Array.isArray(signals.edges) ||
      signals.edges.length !== supported.size
    )
      throw new Error("Classifier edges do not match supported comparisons.");
    for (const {
      type,
      from,
      to,
      relation,
      signals: edgeSignals,
    } of signals.edges) {
      const key = pairKey(from, to);
      if (
        type !== "RELATED_TO" ||
        !isDeepStrictEqual(supported.get(key), {
          relation: choice(relation, relations),
          signals: signalChoices(edgeSignals),
        })
      )
        throw new Error("Classifier edge does not match supported comparison.");
      supported.delete(key);
    }
  }
  return { entries, findings };
}

async function recordEntry(conn, project, sessionId, entry) {
  const { id, role, text, blocks } = entry;
  const scoped = entryKey(sessionId, id);
  const params = {
    scoped,
    sessionId,
    project,
    id,
    role,
    text,
    blocks: JSON.stringify(blocks),
  };
  const [stored] = await rows(
    conn,
    `
    MERGE (e:Entry {id:$scoped}) ON CREATE SET e.sessionId=$sessionId,
      e.project=$project, e.entryId=$id, e.role=$role, e.text=$text, e.blocks=$blocks
    RETURN e.sessionId AS sessionId, e.project AS project, e.entryId AS id, e.role AS role`,
    params,
  );
  if (
    stored.project !== project ||
    stored.sessionId !== sessionId ||
    stored.id !== id ||
    stored.role !== role
  )
    throw new Error(`Conflicting Entry identity: ${scoped}`);
  await rows(
    conn,
    `
    MATCH (s:Session {id:$sessionId}), (e:Entry {id:$scoped})
    MERGE (s)-[:HAS_ENTRY]->(e)`,
    { sessionId, scoped },
  );
}

async function recordFinding(
  conn,
  project,
  sessionId,
  version,
  { kind, judgment, evidence },
) {
  const ids = evidence.map(({ id }) => id);
  const id = JSON.stringify([project, sessionId, version, kind, ...ids]);
  const snapshot = JSON.stringify(evidence);
  const [existing] = await rows(
    conn,
    `
    MATCH (f:Finding {id:$id})
    RETURN f.project AS project, f.sessionId AS sessionId, f.version AS version,
      f.kind AS kind, f.judgment AS judgment, f.snapshot AS snapshot`,
    { id },
  );
  if (existing) {
    if (
      existing.project !== project ||
      existing.sessionId !== sessionId ||
      existing.version !== version ||
      existing.kind !== kind ||
      !isDeepStrictEqual(JSON.parse(existing.judgment), judgment) ||
      !isDeepStrictEqual(JSON.parse(existing.snapshot), JSON.parse(snapshot))
    )
      throw new Error(`Conflicting Finding replay: ${id}`);
    return;
  }
  const status = signalNames
    .slice(0, -1)
    .some((name) => judgment.signals?.[name]?.choice === "yes")
    ? "pending"
    : "ineligible";
  const encoded = JSON.stringify(judgment);
  await rows(
    conn,
    `
    CREATE (:Finding {id:$id, project:$project, sessionId:$sessionId, version:$version,
      kind:$kind, judgment:$judgment, status:$status, snapshot:$snapshot})`,
    {
      id,
      project,
      sessionId,
      version,
      kind,
      judgment: encoded,
      status,
      snapshot,
    },
  );
  for (const rawId of ids) {
    await rows(
      conn,
      `
      MATCH (f:Finding {id:$id}), (e:Entry {id:$entry})
      CREATE (f)-[:FINDING_EVIDENCE]->(e)`,
      { id, entry: entryKey(sessionId, rawId) },
    );
  }
  const relation = judgment.relation?.choice;
  if (relation && relation !== unsupported) {
    await rows(
      conn,
      `
      MATCH (later:Entry {id:$later}), (earlier:Entry {id:$earlier})
      CREATE (later)-[:RELATED_TO {findingId:$id, version:$version, relation:$relation, judgment:$judgment}]->(earlier)`,
      {
        later: entryKey(sessionId, ids[0]),
        earlier: entryKey(sessionId, ids[1]),
        id,
        version,
        relation,
        judgment: encoded,
      },
    );
  }
}

export async function recordSignals(
  conn,
  { project, sessionId, cwd, context, signals, version },
) {
  if (![project, sessionId, cwd, version].every(nonempty))
    throw new Error(
      "Expected project, session ID, working directory and classifier version.",
    );
  const { entries, findings } = observations(context, signals);
  await transaction(conn, async () => {
    const [session] = await rows(
      conn,
      `
      MERGE (s:Session {id:$sessionId}) ON CREATE SET s.project=$project, s.cwd=$cwd
      RETURN s.project AS project, s.cwd AS cwd`,
      { sessionId, project, cwd },
    );
    if (session.project !== project || session.cwd !== cwd)
      throw new Error(`Conflicting Session identity: ${sessionId}`);
    for (const entry of entries.values())
      await recordEntry(conn, project, sessionId, entry);
    for (const finding of findings)
      await recordFinding(conn, project, sessionId, version, finding);
  });
}

// Entry.text may belong to the raw capture path. Only expose the frozen review.
function packetFromRow({ judgment, snapshot, ...packet }) {
  return {
    ...packet,
    judgment: JSON.parse(judgment),
    evidence: JSON.parse(snapshot),
  };
}

export async function pendingPackets(conn, project, limit = 10) {
  if (!nonempty(project) || !Number.isSafeInteger(limit) || limit < 0)
    throw new Error("Expected project and a non-negative integer limit.");
  if (limit === 0) return [];
  const result = await rows(
    conn,
    `
    MATCH (f:Finding {project:$project, status:'pending'})
    RETURN f.id AS id, f.project AS project, f.sessionId AS sessionId,
      f.version AS version, f.kind AS kind, f.judgment AS judgment, f.snapshot AS snapshot
    ORDER BY id LIMIT ${limit}`,
    { project },
  );
  return result.map(packetFromRow);
}

// Exact lookup for an approved draft job; never page through unrelated packets.
export async function pendingPacketById(conn, project, id) {
  if (!nonempty(project) || !nonempty(id))
    throw new Error("Expected a project and finding ID.");
  const [row] = await rows(
    conn,
    `MATCH (f:Finding {id:$id, project:$project, status:'pending'})
    RETURN f.id AS id, f.project AS project, f.sessionId AS sessionId, f.version AS version,
    f.kind AS kind, f.judgment AS judgment, f.snapshot AS snapshot`,
    { project, id },
  );
  return row ? packetFromRow(row) : null;
}

export async function finishFinding(conn, project, id, draft) {
  if (!nonempty(project) || !nonempty(id))
    throw new Error("Expected a project and finding ID.");
  await transaction(conn, async () => {
    const [finding] = await rows(
      conn,
      `
      MATCH (f:Finding {id:$id, project:$project, status:'pending'})
      RETURN f.snapshot AS snapshot, f.kind AS kind`,
      { id, project },
    );
    if (!finding) throw new Error("Finding is not pending in this project.");
    let stored = null;
    if (draft !== null) {
      const approved = new Set(
        JSON.parse(finding.snapshot).map(({ id }) => id),
      );
      if (
        !nonempty(draft?.text) ||
        !Array.isArray(draft.evidence) ||
        !draft.evidence.length ||
        new Set(draft.evidence).size !== draft.evidence.length ||
        ![...draft.evidence].every((citation) => approved.has(citation)) ||
        (finding.kind === "pair" && draft.evidence.length !== approved.size)
      )
        throw new Error(
          "Draft must cite reviewed evidence, including both sources for a pair.",
        );
      stored = JSON.stringify({ text: draft.text, evidence: draft.evidence });
    }
    await rows(
      conn,
      `
      MATCH (f:Finding {id:$id, project:$project, status:'pending'})
      SET f.status=$status, f.draft=$draft`,
      {
        id,
        project,
        status: draft === null ? "declined" : "drafted",
        draft: stored,
      },
    );
  });
}
