function requireValid(condition, message) {
  if (!condition) throw new Error(`Invalid memory decision: ${message}`);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function validateReview(review) {
  requireValid(
    isRecord(review) &&
      review.version === 1 &&
      [review.sessionId, review.project, review.leafId].every(isText) &&
      Array.isArray(review.turns),
    "expected a version 1 review",
  );
  const turnIds = new Set();
  const entries = new Map();
  for (const turn of review.turns) {
    requireValid(
      isRecord(turn) &&
        isText(turn.id) &&
        !turnIds.has(turn.id) &&
        Array.isArray(turn.entries) &&
        turn.entries.length > 0,
      "expected a unique turn ID and nonempty entries",
    );
    turnIds.add(turn.id);
    const sourceIds = new Set();
    for (const entry of turn.entries) {
      requireValid(
        isRecord(entry) &&
          isText(entry.id) &&
          (!entries.has(entry.id) || sourceIds.has(entry.id)) &&
          isText(entry.role) &&
          [entry.text, entry.tool, entry.call, entry.status].every(
            (value) => value === undefined || typeof value === "string",
          ) &&
          (entry.truncated === undefined ||
            typeof entry.truncated === "boolean"),
        `invalid or duplicate entry in turn ${turn.id}`,
      );
      if (!sourceIds.has(entry.id)) entries.set(entry.id, []);
      sourceIds.add(entry.id);
      entries.get(entry.id).push(entry);
    }
  }
  return entries;
}

function excerpt(entry) {
  const { id, role, text, tool, call, status, truncated } = entry;
  return {
    id,
    role,
    ...(text === undefined ? {} : { text }),
    ...(tool === undefined ? {} : { tool }),
    ...(call === undefined ? {} : { call }),
    ...(status === undefined ? {} : { status }),
    ...(truncated === undefined ? {} : { truncated }),
  };
}

function validateOutcome(result, turn, previousTurns, outstanding, replaying) {
  requireValid(
    isRecord(result) &&
      [result.candidates, result.opened, result.closed].every(Array.isArray),
    "expected candidates, opened, and closed arrays",
  );
  const currentIds = new Set(turn.entries.map(({ id }) => id));
  const visibleIds = new Set(currentIds);
  for (const previous of previousTurns) {
    for (const entry of previous.entries) visibleIds.add(entry.id);
  }
  for (const question of outstanding.values()) {
    for (const id of question.evidence) visibleIds.add(id);
  }

  function validateFinding(finding, kind) {
    requireValid(
      isRecord(finding) &&
        isText(finding.text) &&
        Array.isArray(finding.evidence) &&
        finding.evidence.length > 0,
      `expected ${kind} text and nonempty evidence`,
    );
    const evidence = [...finding.evidence];
    requireValid(
      evidence.every((id) => visibleIds.has(id)) &&
        new Set(evidence).size === evidence.length,
      `${kind} evidence must cite distinct visible entry IDs`,
    );
    if (kind === "candidate") {
      requireValid(
        evidence.some((id) => currentIds.has(id)),
        "candidate evidence must cite the current turn",
      );
    }
    return { text: finding.text, evidence };
  }

  const candidates = Array.from(result.candidates, (finding) =>
    validateFinding(finding, "candidate"),
  );
  const opened = Array.from(result.opened, (question, index) => {
    const finding = validateFinding(question, "question");
    const id = `q:${turn.id}:${index + 1}`;
    requireValid(
      !replaying || question.id === id,
      `expected question ID ${id}`,
    );
    return { id, ...finding };
  });
  const closed = [...result.closed];
  requireValid(
    closed.every((id) => outstanding.has(id)) &&
      new Set(closed).size === closed.length,
    "closing requires distinct outstanding question IDs",
  );
  return { turnId: turn.id, candidates, opened, closed };
}

// decide({currentTurn, previousTurns, outstandingQuestions}) only sees reviewed
// context. A citation names a source message, which can have multiple reviewed
// blocks in one turn. Prior outcomes are replayed; omitted questions stay open.
// Three empty arrays represent Skip. Only this function assigns question IDs.
export async function processDecisionTurn(review, index, prior, decide) {
  const entries = validateReview(review);
  requireValid(
    Number.isInteger(index) && index >= 0 && index < review.turns.length,
    "turn index is out of range",
  );
  requireValid(
    Array.isArray(prior) && prior.length === index,
    "prior must be the strict turn prefix",
  );
  requireValid(typeof decide === "function", "expected a decision callback");

  const outstanding = new Map();
  const previousAt = (position) =>
    review.turns.slice(Math.max(0, position - 2), position);
  for (let position = 0; position < index; position++) {
    const turn = review.turns[position];
    const record = prior[position];
    requireValid(
      record?.turnId === turn.id,
      "prior must match the reviewed turn order",
    );
    const outcome = validateOutcome(
      record,
      turn,
      previousAt(position),
      outstanding,
      true,
    );
    for (const id of outcome.closed) outstanding.delete(id);
    for (const question of outcome.opened)
      outstanding.set(question.id, question);
  }

  const turn = review.turns[index];
  const previous = previousAt(index);
  const turnExcerpt = ({ id, entries }) => ({
    id,
    entries: entries.map(excerpt),
  });
  const result = await decide({
    currentTurn: turnExcerpt(turn),
    previousTurns: previous.map(turnExcerpt),
    outstandingQuestions: [...outstanding.values()].map(
      ({ id, text, evidence }) => ({
        id,
        text,
        evidence: [...evidence],
        excerpts: evidence.flatMap((entryId) =>
          entries.get(entryId).map(excerpt),
        ),
      }),
    ),
  });
  return validateOutcome(result, turn, previous, outstanding, false);
}
