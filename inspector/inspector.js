// Database text is untrusted; render it as text, never as markup.
function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function link(kind, id, label) {
  const anchor = element("a", label);
  anchor.href = `#${new URLSearchParams({ [kind]: id })}`;
  return anchor;
}

function meta(...parts) {
  return element("p", parts.filter(Boolean).join(" · "), "label");
}

function section(title, { items, more }, render, empty) {
  const result = element("section");
  result.append(element("h3", title));
  if (!items.length) result.append(element("p", empty));
  else result.append(...items.map(render));
  if (more) result.append(meta(`Showing the first ${items.length}.`));
  return result;
}

async function api(kind, params, signal) {
  const response = await fetch(`/api/${kind}?${new URLSearchParams(params)}`, {
    headers: { "x-weft-inspector": "1" },
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

const sessions = document.querySelector("#sessions");
const status = document.querySelector("#sessions-status");
const moreSessions = document.querySelector("#more-sessions");
const detail = document.querySelector("#detail");
let offset = 0;

async function loadSessions() {
  moreSessions.disabled = true;
  status.textContent = "Loading sessions…";
  try {
    const { items, more } = await api("sessions", { offset });
    for (const session of items) {
      const item = element("li");
      item.append(
        link("session", session.id, session.preview || session.id),
        meta(session.startedAt, session.cwd),
      );
      sessions.append(item);
    }
    offset += items.length;
    moreSessions.hidden = !more;
    moreSessions.textContent = "Load older sessions";
    status.textContent = offset
      ? ""
      : "No imported sessions in this database yet.";
  } catch (error) {
    status.textContent = error.message;
    moreSessions.hidden = false;
    moreSessions.textContent = "Retry";
  } finally {
    moreSessions.disabled = false;
  }
}

function renderSession(session) {
  const takeawayList = section(
    "Takeaways",
    session.takeaways,
    (takeaway) => {
      const item = element("article");
      item.append(
        link("takeaway", takeaway.id, takeaway.preview || takeaway.id),
      );
      return item;
    },
    "This session has no imported takeaways.",
  );
  return [
    element("h2", "Session"),
    meta(session.id, session.startedAt, session.cwd),
    element("p", session.passage || "No session passage.", "prose"),
    ...(session.passageClipped ? [meta("Passage shortened for display.")] : []),
    takeawayList,
  ];
}

function renderTakeaway(takeaway) {
  const citations = section(
    "Cited messages",
    takeaway.citations,
    (citation) => {
      const item = element("article");
      item.append(
        meta(
          citation.role,
          citation.timestamp,
          `Entry ${citation.id}`,
          `Session ${citation.sessionId}`,
        ),
        element("p", citation.text || "No message text.", "prose"),
      );
      if (citation.clipped) item.append(meta("Message shortened for display."));
      return item;
    },
    "This takeaway has no citations.",
  );
  function related(title, neighbors) {
    return section(
      title,
      neighbors,
      (neighbor) => {
        const item = element("article");
        item.append(
          meta(neighbor.relation),
          link("takeaway", neighbor.id, neighbor.preview || neighbor.id),
        );
        return item;
      },
      "No relationships in this direction.",
    );
  }
  const source = element("p");
  if (takeaway.sessionId)
    source.append(
      link("session", takeaway.sessionId, "Back to source session"),
    );
  else source.textContent = "No source session linked.";
  return [
    source,
    element("h2", "Takeaway"),
    meta(takeaway.id),
    element("p", takeaway.text || "No takeaway text.", "prose"),
    ...(takeaway.scope ? [meta(`Scope: ${takeaway.scope}`)] : []),
    citations,
    related("Outgoing relationships", takeaway.outgoing),
    related("Incoming relationships", takeaway.incoming),
  ];
}

let selection;
async function showSelection() {
  selection?.abort();
  selection = new AbortController();
  const { signal } = selection;
  const [kind, id] =
    new URLSearchParams(location.hash.slice(1)).entries().next().value ?? [];
  if (!id || (kind !== "session" && kind !== "takeaway")) {
    detail.replaceChildren(
      element(
        "p",
        "Select a session to explore its takeaways and cited messages.",
      ),
    );
    return;
  }
  detail.replaceChildren(element("p", "Loading…"));
  try {
    const data = await api(kind, { id }, signal);
    if (signal.aborted) return;
    detail.replaceChildren(
      ...(kind === "session" ? renderSession(data) : renderTakeaway(data)),
    );
    detail.focus();
  } catch (error) {
    if (!signal.aborted)
      detail.replaceChildren(element("p", error.message, "prose"));
  }
}

moreSessions.addEventListener("click", loadSessions);
window.addEventListener("hashchange", showSelection);
loadSessions();
showSelection();
